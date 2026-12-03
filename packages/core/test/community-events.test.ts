import { memberships, subAccountMembers, withService, withUser, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createCommunity,
  createCourse,
  createSubAccount,
  deleteCommunityEvent,
  enrollByEmail,
  ensureGeneralCommunity,
  eventIcs,
  eventInputValue,
  getCourse,
  googleCalendarLink,
  isEventLink,
  listCommunityEvents,
  saveCommunityEvent,
  studentEvents,
  updateCommunity,
  updateCourse,
} from "../src";

let t: TestDb;
let owner: string;
let viewer: string;
let agencyId: string;
let subAccountId: string;
let groupId: string;
let generalId: string;
let vipId: string;
let priya: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>, user = owner) => withUser(t.admin, { sub: user }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
/** "YYYY-MM-DDTHH:MM" on the Kolkata clock, some minutes from now. */
const inMinutes = (m: number) => eventInputValue(new Date(Date.now() + m * 60_000), "Asia/Kolkata");

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  viewer = await t.createUser("viewer@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
  // A team member who can open Community but not moderate it.
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId, userId: viewer, role: "user", modules: ["community"] });
  const [m] = await t.admin.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.userId, viewer), eq(memberships.subAccountId, subAccountId)));
  await t.admin.execute(sql`insert into public.membership_overrides (membership_id, permission_key, effect) values (${m!.id}, 'community.moderate', 'deny') on conflict (membership_id, permission_key) do update set effect = 'deny'`);
  const courseId = await as((tx) => createCourse(tx, scope(), "Bootcamp"));
  await as((tx) => updateCourse(tx, subAccountId, courseId, { title: "Bootcamp", description: "", coverImageUrl: "", status: "published" }));
  groupId = (await as((tx) => getCourse(tx, subAccountId, courseId)))!.group!.id;
  priya = await as((tx) => enrollByEmail(tx, scope(), courseId, { email: "priya@example.com", name: "Priya Sharma" }));
  generalId = (await as((tx) => ensureGeneralCommunity(tx, { agencyId, subAccountId })))!;
  vipId = await as((tx) => createCommunity(tx, scope(), "VIP circle"));
  await as((tx) => updateCommunity(tx, subAccountId, vipId, { name: "VIP circle", description: "", status: "published" }));
  for (const id of [groupId, generalId]) await t.admin.execute(sql`update communities set status = 'published' where id = ${id}`);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("community events", () => {
  it("are added on the account's clock and shown to members of spaces they can open", async () => {
    const call = await as((tx) => saveCommunityEvent(tx, scope(), generalId, { title: "Live Q&A", startsAt: "2030-01-15T19:00", durationMinutes: 60, location: "https://meet.example.com/abc", description: "Bring questions" }));
    await as((tx) => saveCommunityEvent(tx, scope(), groupId, { title: "Bootcamp call", startsAt: inMinutes(-30), durationMinutes: 60 }));
    await as((tx) => saveCommunityEvent(tx, scope(), groupId, { title: "Finished", startsAt: inMinutes(-120), durationMinutes: 30 }));
    await as((tx) => saveCommunityEvent(tx, scope(), vipId, { title: "VIP dinner", startsAt: inMinutes(60), durationMinutes: 120, location: "Taj, Mumbai" }));

    // 7 pm in Kolkata is 13:30 UTC.
    const [stored] = (await as((tx) => listCommunityEvents(tx, generalId))).filter((e) => e.id === call);
    expect(stored!.startsAt.toISOString()).toBe("2030-01-15T13:30:00.000Z");
    expect(eventInputValue(stored!.startsAt, "Asia/Kolkata")).toBe("2030-01-15T19:00");

    // Priya is in the main community and the course group, not the VIP circle; running events show, finished ones don't.
    // (The Q&A is more than 90 days out, so it isn't listed yet.)
    const mine = await server((tx) => studentEvents(tx, subAccountId, priya));
    expect(mine.timezone).toBe("Asia/Kolkata");
    expect(mine.events.map((e) => e.title)).toEqual(["Bootcamp call"]);
    expect(mine.events[0]).toMatchObject({ community_id: groupId, kind: "group", community_name: "Bootcamp" });

    await as((tx) => saveCommunityEvent(tx, scope(), generalId, { id: call, title: "Live Q&A", startsAt: inMinutes(24 * 60), durationMinutes: 45, location: "https://meet.example.com/abc", description: "Bring questions" }));
    expect((await server((tx) => studentEvents(tx, subAccountId, priya))).events.map((e) => e.title)).toEqual(["Bootcamp call", "Live Q&A"]);
    expect((await as((tx) => listCommunityEvents(tx, groupId, "past"))).map((e) => e.title)).toEqual(["Finished"]);

    // Draft spaces hide their events.
    await t.admin.execute(sql`update communities set status = 'draft' where id = ${groupId}`);
    expect((await server((tx) => studentEvents(tx, subAccountId, priya))).events.map((e) => e.title)).toEqual(["Live Q&A"]);
    await t.admin.execute(sql`update communities set status = 'published' where id = ${groupId}`);
  });

  it("need \"Moderate the community\" to change, and check their input", async () => {
    const [e] = await as((tx) => listCommunityEvents(tx, vipId));
    expect(await as((tx) => listCommunityEvents(tx, vipId), viewer)).toHaveLength(1);
    await expect(as((tx) => saveCommunityEvent(tx, scope(), vipId, { title: "Mine", startsAt: inMinutes(10), durationMinutes: 30 }), viewer)).rejects.toThrow("Moderate the community");
    await expect(as((tx) => deleteCommunityEvent(tx, subAccountId, e!.id), viewer)).rejects.toThrow("Moderate the community");
    await expect(as((tx) => saveCommunityEvent(tx, scope(), vipId, { title: "", startsAt: inMinutes(10), durationMinutes: 30 }))).rejects.toThrow("Give the event a name");
    await expect(as((tx) => saveCommunityEvent(tx, scope(), vipId, { title: "x", startsAt: "tomorrow", durationMinutes: 30 }))).rejects.toThrow("Pick the date and time");
    await expect(as((tx) => saveCommunityEvent(tx, scope(), vipId, { title: "x", startsAt: inMinutes(10), durationMinutes: 2 }))).rejects.toThrow("At least 5 minutes");
    await expect(as((tx) => saveCommunityEvent(tx, scope(), vipId, { title: "x", startsAt: inMinutes(10), durationMinutes: 30, location: "javascript:alert(1)" }))).rejects.toThrow("normal link");
    await as((tx) => deleteCommunityEvent(tx, subAccountId, e!.id));
    expect(await as((tx) => listCommunityEvents(tx, vipId))).toEqual([]);
  });

  it("export to calendars", () => {
    const event = { id: "11111111-2222-3333-4444-555555555555", title: "Live Q&A; part 2, with Dr. N", description: "Line one\nLine two", starts_at: "2030-01-15T13:30:00.000Z", duration_minutes: 45, location: "https://meet.example.com/abc" };
    const ics = eventIcs(event, "Lets Conceive", "https://app.test/learn/x/calendar");
    expect(ics).toContain("DTSTART:20300115T133000Z\r\n");
    expect(ics).toContain("DTEND:20300115T141500Z\r\n");
    expect(ics).toContain("SUMMARY:Live Q&A\\; part 2\\, with Dr. N\r\n");
    expect(ics).toContain("DESCRIPTION:Line one\\nLine two\\n\\nhttps://app.test/learn/x/calendar");
    expect(ics.split("\r\n").every((line) => Buffer.byteLength(line) <= 75)).toBe(true);
    const g = new URL(googleCalendarLink(event));
    expect(g.searchParams.get("dates")).toBe("20300115T133000Z/20300115T141500Z");
    expect(g.searchParams.get("text")).toBe(event.title);
    expect(isEventLink(event.location)).toBe(true);
    expect(isEventLink("Taj, Mumbai")).toBe(false);
    expect(isEventLink("javascript:alert(1)")).toBe(false);
  });
});
