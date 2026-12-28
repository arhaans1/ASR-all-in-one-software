import { agencyMembers, appointments, calendarMembers, calendars, contacts, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { addCalendarBlock, createAgency, createCalendar, createSubAccount, getCalendar, listAccountTeam, listCalendarMembers, listHostCandidates, saveCalendarTeam } from "../src";

/** Who can host on a client's calendars (docs/CALENDARS.md "Who can host"). */
let t: TestDb;
let agencyId: string;
let subAccountId: string;
let otherSubId: string;
let calendarId: string;
const U: Record<"owner" | "idle" | "host" | "member" | "booked" | "elsewhere" | "asha" | "boss", string> = {} as never;
const as = <T>(user: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: user }, fn);
const ids = async (viewer: string, sub = subAccountId) => (await as(viewer, (tx) => listHostCandidates(tx, sub))).map((p) => p.userId).sort();
const sorted = (...people: string[]) => [...people].sort();
const scope = () => ({ agencyId, subAccountId });

beforeAll(async () => {
  t = await createTestDb();
  for (const k of ["owner", "idle", "host", "member", "booked", "elsewhere", "asha", "boss"] as const) U[k] = await t.createUser(`${k}@example.com`);
  agencyId = await as(U.owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(U.owner, (tx) => createSubAccount(tx, { agencyId, name: "Gurukul" }));
  otherSubId = await as(U.owner, (tx) => createSubAccount(tx, { agencyId, name: "Other client" }));
  await t.admin.insert(agencyMembers).values([U.idle, U.host, U.member, U.booked, U.elsewhere].map((userId) => ({ agencyId, userId, role: "staff" as const })));
  await t.admin.insert(subAccountMembers).values([
    { agencyId, subAccountId, userId: U.asha, role: "user", modules: ["calendars"] },
    { agencyId, subAccountId, userId: U.boss, role: "admin" },
  ]);
  // Another client's calendar doesn't make its host a candidate here.
  await as(U.owner, (tx) => createCalendar(tx, { agencyId, subAccountId: otherSubId, userId: U.elsewhere }, "Elsewhere"));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("listHostCandidates", () => {
  it("lists the client's own team and none of the agency's", async () => {
    expect(await ids(U.owner)).toEqual(sorted(U.asha, U.boss));
    expect(await ids(U.boss)).toEqual(sorted(U.asha, U.boss));
    // Conversations, mentions and forms still offer both teams.
    expect((await as(U.owner, (tx) => listAccountTeam(tx, subAccountId))).map((p) => p.userId).sort()).toEqual(Object.values(U).sort());
  });

  it("refuses an agency teammate who isn't on the client's team as host, team member or for blocked time", async () => {
    calendarId = await as(U.boss, (tx) => createCalendar(tx, { ...scope(), userId: U.boss }, "Consultation"));
    await expect(as(U.owner, (tx) => saveCalendarTeam(tx, scope(), calendarId, { kind: "single", ownerUserId: U.idle, members: [] }))).rejects.toThrow("must be on this client's team");
    await expect(as(U.owner, (tx) => saveCalendarTeam(tx, scope(), calendarId, { kind: "round_robin", members: [{ userId: U.asha }, { userId: U.idle }] }))).rejects.toThrow("must be on this client's team");
    expect((await as(U.owner, (tx) => getCalendar(tx, subAccountId, calendarId)))!.kind).toBe("single");
    const startsAt = new Date(Date.now() + 86_400_000).toISOString();
    const endsAt = new Date(Date.now() + 90_000_000).toISOString();
    await expect(as(U.owner, (tx) => addCalendarBlock(tx, scope(), { calendarId: null, userId: U.idle, title: null, startsAt, endsAt }))).rejects.toThrow("Pick someone who works in this account.");
  });

  it("keeps people already on a calendar or appointment, for the agency and the client alike", async () => {
    await t.admin.update(calendars).set({ ownerUserId: U.host }).where(eq(calendars.id, calendarId));
    await t.admin.insert(calendarMembers).values({ agencyId, subAccountId, calendarId, userId: U.member });
    const [contact] = await t.admin.insert(contacts).values({ agencyId, subAccountId, firstName: "Meera" }).returning({ id: contacts.id });
    const startsAt = new Date(Date.now() - 86_400_000);
    await t.admin.insert(appointments).values({ agencyId, subAccountId, calendarId, contactId: contact!.id, assignedUserId: U.booked, startsAt, endsAt: new Date(startsAt.getTime() + 1_800_000) });
    const all = sorted(U.asha, U.boss, U.host, U.member, U.booked);
    expect(await ids(U.owner)).toEqual(all);
    expect(await ids(U.boss)).toEqual(all);
    expect((await as(U.boss, (tx) => listHostCandidates(tx, subAccountId))).find((p) => p.userId === U.host)!.email).toBe("host@example.com");
  });

  it("saves a calendar again with its existing agency host and member", async () => {
    await as(U.boss, (tx) => saveCalendarTeam(tx, scope(), calendarId, { kind: "round_robin", ownerUserId: U.host, members: [{ userId: U.member }, { userId: U.asha }] }));
    expect((await as(U.boss, (tx) => listCalendarMembers(tx, calendarId))).map((m) => m.userId).sort()).toEqual(sorted(U.member, U.asha));
  });

  it("still lists a host who has left the agency", async () => {
    await t.admin.delete(agencyMembers).where(and(eq(agencyMembers.agencyId, agencyId), eq(agencyMembers.userId, U.host)));
    expect((await as(U.boss, (tx) => listHostCandidates(tx, subAccountId))).find((p) => p.userId === U.host)).toEqual({ userId: U.host, name: "Team member", email: "" });
  });
});
