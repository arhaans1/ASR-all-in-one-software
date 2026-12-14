import { withAnon, withUser, type UserTx } from "@asr/db";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { bookAppointment, bookingPageSlots, createAgency, createCalendar, createSubAccount, getCalendar, getPublicCalendar, lookBusy, updateCalendar, ymdInZone, type WeeklyHours } from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

const TZ = "Asia/Kolkata";
/** Ten hourly times a day (09:00 to 18:00 IST) for three days. */
const day = (d: number) => Array.from({ length: 10 }, (_, h) => new Date(`2027-01-${String(10 + d).padStart(2, "0")}T${String(9 + h).padStart(2, "0")}:00:00+05:30`));
const slots = [...day(0), ...day(1), ...day(2)];
const perDay = (list: Date[]) => {
  const counts: Record<string, number> = {};
  for (const t of list) counts[ymdInZone(t, TZ)] = (counts[ymdInZone(t, TZ)] ?? 0) + 1;
  return counts;
};

describe("lookBusy (pure)", () => {
  it("hides the share of each day's times, rounded down, the same ones every time", () => {
    const shown = lookBusy(slots, 30, "cal-1", TZ);
    expect(perDay(shown)).toEqual({ "2027-01-10": 7, "2027-01-11": 7, "2027-01-12": 7 });
    expect(lookBusy(slots, 30, "cal-1", TZ)).toEqual(shown);
    // Still soonest first, and only times that were open.
    expect(shown.map(Number)).toEqual([...shown].sort((a, b) => +a - +b).map(Number));
    expect(shown.every((t) => slots.some((s) => +s === +t))).toBe(true);
    // Another calendar hides other times.
    expect(lookBusy(slots, 30, "cal-2", TZ)).not.toEqual(shown);
  });

  it("hides at most 50 %, always leaves one time a day, and 0 changes nothing", () => {
    expect(perDay(lookBusy(slots, 90, "cal-1", TZ))).toEqual({ "2027-01-10": 5, "2027-01-11": 5, "2027-01-12": 5 });
    expect(lookBusy([slots[0]!], 50, "cal-1", TZ)).toEqual([slots[0]]);
    expect(lookBusy(day(0).slice(0, 3), 50, "cal-1", TZ)).toHaveLength(2);
    expect(lookBusy(slots, 0, "cal-1", TZ)).toBe(slots);
  });

  it("days follow the calendar's time zone", () => {
    // 23:00 and 23:30 IST on the 10th are the 10th in IST but 17:30 / 18:00 UTC: one IST day of 2 → 1 hidden.
    const late = [new Date("2027-01-10T23:00:00+05:30"), new Date("2027-01-10T23:30:00+05:30")];
    expect(lookBusy(late, 50, "x", TZ)).toHaveLength(1);
  });
});

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let calendarId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const visitor = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);
const allDay = { start: "09:00", end: "19:00" };
const everyDay: WeeklyHours = { mon: [allDay], tue: [allDay], wed: [allDay], thu: [allDay], fri: [allDay], sat: [allDay], sun: [allDay] };
const fail = (p: Promise<unknown>) => p.then(() => "ok", (e: Error) => e.message);
const save = async (extra: Record<string, unknown>) => {
  const cal = (await as(owner, (tx) => getCalendar(tx, subAccountId, calendarId)))!;
  return as(owner, (tx) => updateCalendar(tx, subAccountId, calendarId, { ...cal, ...extra } as Parameters<typeof updateCalendar>[3]));
};

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  calendarId = await as(owner, (tx) => createCalendar(tx, { agencyId, subAccountId, userId: owner }, "Free consultation"));
  await save({ minNoticeMinutes: 0, bufferMinutes: 0, slotIntervalMinutes: 60, durationMinutes: 60, weeklyHours: everyDay, timezone: TZ, maxDaysAhead: 7 });
});

afterAll(async () => {
  await t?.cleanup();
});

describe("look busy on a calendar", () => {
  it("is off by default; the booking page gets the share and hides that many times a day", async () => {
    const before = (await visitor((tx) => getPublicCalendar(tx, calendarId)))!;
    expect(before.lookBusyPercent).toBe(0);
    const all = bookingPageSlots(before, [], []);

    await save({ lookBusyPercent: 40 });
    const pub = (await visitor((tx) => getPublicCalendar(tx, calendarId)))!;
    expect(pub.lookBusyPercent).toBe(40);
    const shown = bookingPageSlots(pub, [], []);
    const want = Object.fromEntries(Object.entries(perDay(all)).map(([d, n]) => [d, n - Math.min(Math.floor(n * 0.4), n - 1)]));
    expect(perDay(shown)).toEqual(want);
    expect(bookingPageSlots(pub, [], [])).toEqual(shown);
  });

  it("hidden times can still be booked (display only)", async () => {
    const pub = (await visitor((tx) => getPublicCalendar(tx, calendarId)))!;
    const shown = new Set(bookingPageSlots(pub, [], []).map(Number));
    const hidden = bookingPageSlots({ ...pub, lookBusyPercent: 0 }, [], []).find((s) => !shown.has(+s))!;
    expect(hidden).toBeDefined();
    const res = await visitor((tx) => bookAppointment(tx, calendarId, { startsAt: hidden.toISOString(), name: "Neha Joshi", email: "neha@example.com", phone: "", notes: "" }));
    expect(res.appointmentId).toBeTruthy();
  });

  it("refuses more than 50 %, and group calendars never hide seats", async () => {
    expect(await fail(save({ lookBusyPercent: 60 }))).toContain("Hide at most 50 % of the times");
    await save({ seatsPerSlot: 5 });
    const pub = (await visitor((tx) => getPublicCalendar(tx, calendarId)))!;
    expect(pub.lookBusyPercent).toBe(0);
    expect(bookingPageSlots({ ...pub, lookBusyPercent: 40 }, [], [])).toEqual(bookingPageSlots(pub, [], []));
  });
});
