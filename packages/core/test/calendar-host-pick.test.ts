import { appointments, calendarMembers, profiles, subAccountMembers, withAnon, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { bookAppointment, createAgency, createCalendar, createSubAccount, getCalendar, getPublicCalendar, pickableHosts, saveCalendarTeam, updateCalendar, type WeeklyHours } from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let asha: string;
let ravi: string;
let agencyId: string;
let subAccountId: string;
let calendarId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const visitor = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);
const allDay = { start: "00:00", end: "23:45" };
const everyDay: WeeklyHours = { mon: [allDay], tue: [allDay], wed: [allDay], thu: [allDay], fri: [allDay], sat: [allDay], sun: [allDay] };
const at = (hh: number) => new Date(`${new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10)}T${String(hh).padStart(2, "0")}:00:00+05:30`);
const book = (when: Date, name: string, hostId?: string) =>
  visitor((tx) => bookAppointment(tx, calendarId, { startsAt: when.toISOString(), name, email: `${name.toLowerCase().replace(/\W+/g, ".")}@example.com`, phone: "", notes: "", hostId }));
const fail = (p: Promise<unknown>) => p.then(() => "ok", (e: Error) => e.message);
const assigned = async (id: string) => (await t.admin.select().from(appointments).where(eq(appointments.id, id)))[0]!.assignedUserId;
const team = (picks?: boolean) =>
  as(owner, (tx) => saveCalendarTeam(tx, { agencyId, subAccountId }, calendarId, { kind: "round_robin", members: [{ userId: asha }, { userId: ravi }], ...(picks === undefined ? {} : { visitorPicksHost: picks }) }));

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  asha = await t.createUser("asha@example.com");
  ravi = await t.createUser("ravi@example.com");
  await t.admin.update(profiles).set({ fullName: "Asha Rao" }).where(eq(profiles.id, asha));
  await t.admin.update(profiles).set({ fullName: " " }).where(eq(profiles.id, ravi));
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await t.admin.insert(subAccountMembers).values([
    { subAccountId, agencyId, userId: asha, role: "user", modules: ["calendars"] },
    { subAccountId, agencyId, userId: ravi, role: "user", modules: ["calendars"] },
  ]);
  calendarId = await as(owner, (tx) => createCalendar(tx, { agencyId, subAccountId, userId: owner }, "Free consultation"));
  const cal = (await as(owner, (tx) => getCalendar(tx, subAccountId, calendarId)))!;
  await as(owner, (tx) => updateCalendar(tx, subAccountId, calendarId, { ...cal, minNoticeMinutes: 0, bufferMinutes: 0, slotIntervalMinutes: 60, durationMinutes: 60, weeklyHours: everyDay }));
  await team();
});

afterAll(async () => {
  await t?.cleanup();
});

describe("visitors pick who they meet", () => {
  it("is off by default: the booking page names nobody and a chosen member is refused", async () => {
    const pub = (await visitor((tx) => getPublicCalendar(tx, calendarId)))!;
    expect(pub.members).toHaveLength(2);
    expect(pub.members.every((m) => !("name" in m))).toBe(true);
    expect(pickableHosts(pub)).toEqual([]);
    expect(await fail(book(at(9), "Neha Joshi", pub.members[0]!.id))).toBe("Pick someone from the list, or anyone available.");
  });

  it("names the team (never emails), books the chosen member, and says when they're taken", async () => {
    await team(true);
    expect((await as(owner, (tx) => getCalendar(tx, subAccountId, calendarId)))!.visitorPicksHost).toBe(true);
    // Saving the team without the setting keeps it.
    await team();
    const pub = (await visitor((tx) => getPublicCalendar(tx, calendarId)))!;
    const [m] = await t.admin.select().from(calendarMembers).where(eq(calendarMembers.userId, ravi));
    const hosts = pickableHosts(pub);
    expect(hosts.map((h) => h.name).sort()).toEqual(["Asha Rao", "Team member"]);
    expect(JSON.stringify(pub)).not.toContain("@example.com");
    const ashaId = hosts.find((h) => h.name === "Asha Rao")!.id;
    const raviId = m!.id;

    const first = await book(at(10), "Neha Joshi", raviId);
    expect(await assigned(first.appointmentId)).toBe(ravi);
    // Ravi is taken at 10:00; Asha still is free then, and "anyone available" gets her.
    expect(await fail(book(at(10), "Kiran Shah", raviId))).toBe("Team member isn't free at that time any more. Please pick another.");
    const second = await book(at(10), "Kiran Shah", ashaId);
    expect(await assigned(second.appointmentId)).toBe(asha);
    expect(await fail(book(at(10), "Dev Patel"))).toMatch(/isn't available any more/);
    const third = await book(at(11), "Dev Patel");
    expect([asha, ravi]).toContain(await assigned(third.appointmentId));
    expect(await fail(book(at(12), "Ola Ade", "00000000-0000-4000-8000-000000000000"))).toBe("Pick someone from the list, or anyone available.");
  });

  it("only applies to round robin", async () => {
    await as(owner, (tx) => saveCalendarTeam(tx, { agencyId, subAccountId }, calendarId, { kind: "collective", members: [{ userId: asha }, { userId: ravi }], visitorPicksHost: true }));
    expect((await as(owner, (tx) => getCalendar(tx, subAccountId, calendarId)))!.visitorPicksHost).toBe(false);
    const pub = (await visitor((tx) => getPublicCalendar(tx, calendarId)))!;
    expect(pickableHosts(pub)).toEqual([]);
  });
});
