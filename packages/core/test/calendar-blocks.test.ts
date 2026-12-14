import { subAccountMembers, withAnon, withService, withUser, type UserTx } from "@asr/db";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addCalendarBlock,
  blockRangeFromLocal,
  bookAppointment,
  createAgency,
  createCalendar,
  createSubAccount,
  deleteCalendarBlock,
  externalBusy,
  getCalendar,
  listCalendarBlocks,
  updateCalendar,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let staff: string;
let agencyId: string;
let subAccountId: string;
let otherSubId: string;
let calendarId: string;
let otherCalendarId: string;
const as = <T>(user: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: user }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const allDay = { start: "00:00", end: "23:00" };
const DAY = 86_400_000;
const D = new Date(Date.now() + 3 * DAY).toISOString().slice(0, 10);
const at = (hh: number) => new Date(`${D}T${String(hh).padStart(2, "0")}:00:00Z`);
const fail = (p: Promise<unknown>) => p.then(() => "ok", (e: Error) => e.message);
const noFetch = (() => Promise.reject(new Error("no network in tests"))) as unknown as typeof fetch;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  staff = await t.createUser("staff@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Coach" }));
  otherSubId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Other" }));
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId, userId: staff, role: "user", modules: ["calendars"] });
  calendarId = await as(owner, (tx) => createCalendar(tx, { agencyId, subAccountId, userId: owner }, "Strategy call"));
  otherCalendarId = await as(owner, (tx) => createCalendar(tx, { agencyId, subAccountId: otherSubId, userId: owner }, "Elsewhere"));
  const cal = (await as(owner, (tx) => getCalendar(tx, subAccountId, calendarId)))!;
  await as(owner, (tx) =>
    updateCalendar(tx, subAccountId, calendarId, {
      ...cal,
      timezone: "UTC",
      durationMinutes: 60,
      slotIntervalMinutes: 60,
      minNoticeMinutes: 0,
      bufferMinutes: 0,
      meetingLink: "none",
      weeklyHours: { mon: [allDay], tue: [allDay], wed: [allDay], thu: [allDay], fri: [allDay], sat: [allDay], sun: [allDay] },
    }),
  );
});
afterAll(async () => {
  await t?.cleanup();
});

describe("the block off time form's dates and times", () => {
  it("reads them in the account's time zone", () => {
    expect(blockRangeFromLocal({ date: "2031-01-06", from: "13:00", to: "14:00" }, "Asia/Kolkata")).toEqual({
      startsAt: new Date("2031-01-06T07:30:00Z"),
      endsAt: new Date("2031-01-06T08:30:00Z"),
    });
    // All day, over several days: up to midnight after the last day.
    expect(blockRangeFromLocal({ date: "2031-01-06", endDate: "2031-01-08", allDay: true }, "Asia/Kolkata")).toEqual({
      startsAt: new Date("2031-01-05T18:30:00Z"),
      endsAt: new Date("2031-01-08T18:30:00Z"),
    });
    expect(blockRangeFromLocal({ date: "2031-01-06", allDay: true }, "UTC").endsAt).toEqual(new Date("2031-01-07T00:00:00Z"));
  });

  it("says what's missing", () => {
    expect(() => blockRangeFromLocal({ date: "" }, "UTC")).toThrow("Pick a date.");
    expect(() => blockRangeFromLocal({ date: "2031-01-06", endDate: "2031-01-05", allDay: true }, "UTC")).toThrow("The last day can't be before the first.");
    expect(() => blockRangeFromLocal({ date: "2031-01-06", from: "13:00" }, "UTC")).toThrow("Pick the start and end times.");
  });
});

describe("blocked time", () => {
  it("takes a calendar's time off its booking page, and only that time", async () => {
    const id = await as(owner, (tx) => addCalendarBlock(tx, { agencyId, subAccountId }, { calendarId, title: "Dentist", startsAt: at(10), endsAt: at(12) }));
    const busy = await server((tx) => externalBusy(tx, calendarId, at(0), at(23), noFetch));
    expect(busy).toEqual([{ start: at(10), end: at(12) }]);
    const visitor = (h: number, email: string) =>
      withAnon(t.admin, (tx) => bookAppointment(tx, calendarId, { startsAt: at(h).toISOString(), name: "Asha Rao", email, phone: "", notes: "" }, busy));
    expect(await fail(visitor(11, "asha@example.com"))).toMatch(/taken|available|open/i);
    expect(await fail(visitor(12, "ravi@example.com"))).toBe("ok");
    expect(await as(owner, (tx) => deleteCalendarBlock(tx, subAccountId, id))).toBe(true);
    expect(await server((tx) => externalBusy(tx, calendarId, at(0), at(23), noFetch))).toEqual([]);
  });

  it("blocks the one-person calendar's host when their own time is blocked", async () => {
    const id = await as(owner, (tx) => addCalendarBlock(tx, { agencyId, subAccountId }, { userId: owner, startsAt: at(14), endsAt: at(15) }));
    expect(await server((tx) => externalBusy(tx, calendarId, at(0), at(23), noFetch))).toEqual([{ start: at(14), end: at(15) }]);
    const listed = await as(staff, (tx) => listCalendarBlocks(tx, subAccountId, at(0), at(23)));
    expect(listed.map((b) => [b.id, b.userName, b.title])).toEqual([[id, "owner", null]]);
    await as(owner, (tx) => deleteCalendarBlock(tx, subAccountId, id));
  });

  it("lets team members block only their own time, and checks the calendar and person", async () => {
    const scope = { agencyId, subAccountId };
    const mine = await as(staff, (tx) => addCalendarBlock(tx, scope, { userId: staff, title: "Lunch", startsAt: at(13), endsAt: at(14) }));
    expect(await fail(as(staff, (tx) => addCalendarBlock(tx, scope, { calendarId, startsAt: at(13), endsAt: at(14) })))).toMatch(/block off your own time/);
    expect(await fail(as(staff, (tx) => addCalendarBlock(tx, scope, { userId: owner, startsAt: at(13), endsAt: at(14) })))).toMatch(/block off your own time/);
    expect(await fail(as(owner, (tx) => addCalendarBlock(tx, scope, { calendarId: otherCalendarId, startsAt: at(13), endsAt: at(14) })))).toBe("Pick a calendar from this account.");
    const stranger = await t.createUser("stranger@example.com");
    expect(await fail(as(owner, (tx) => addCalendarBlock(tx, scope, { userId: stranger, startsAt: at(13), endsAt: at(14) })))).toBe("Pick someone who works in this account.");
    expect(await fail(as(owner, (tx) => addCalendarBlock(tx, scope, { calendarId, userId: owner, startsAt: at(13), endsAt: at(14) })))).toBe("Block either a calendar or a team member.");
    expect(await fail(as(owner, (tx) => addCalendarBlock(tx, scope, { calendarId, startsAt: at(14), endsAt: at(13) })))).toBe("The end has to be after the start.");
    expect(await fail(as(owner, (tx) => addCalendarBlock(tx, scope, { calendarId, startsAt: at(1), endsAt: new Date(at(1).getTime() + 32 * DAY) })))).toBe("Block at most 31 days at a time.");
    // They remove their own; not a manager's, and nothing by a made-up id.
    const managers = await as(owner, (tx) => addCalendarBlock(tx, scope, { calendarId, startsAt: at(16), endsAt: at(17) }));
    expect(await as(staff, (tx) => deleteCalendarBlock(tx, subAccountId, managers))).toBe(false);
    expect(await as(staff, (tx) => deleteCalendarBlock(tx, subAccountId, "not-an-id"))).toBe(false);
    expect(await as(staff, (tx) => deleteCalendarBlock(tx, subAccountId, mine))).toBe(true);
    expect(await as(owner, (tx) => deleteCalendarBlock(tx, subAccountId, managers))).toBe(true);
  });
});
