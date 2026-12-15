import { withAnon, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { availableSlots, bookAppointment, createAgency, createCalendar, createSubAccount, getCalendar, getPublicCalendar, updateCalendar, type AvailabilitySettings, type WeeklyHours } from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

const DAY = 86_400_000;
const day = (n: number) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);
const at = (ymd: string, hhmm: string) => new Date(`${ymd}T${hhmm}:00Z`);
const D = day(3);
const allDay = { start: "09:00", end: "19:00" };
const everyDay: WeeklyHours = { mon: [allDay], tue: [allDay], wed: [allDay], thu: [allDay], fri: [allDay], sat: [allDay], sun: [allDay] };

describe("gaps before and after (pure)", () => {
  const base: AvailabilitySettings = {
    durationMinutes: 30,
    slotIntervalMinutes: 15,
    bufferMinutes: 30,
    bufferBeforeMinutes: 15,
    minNoticeMinutes: 0,
    maxDaysAhead: 10,
    timezone: "UTC",
    weeklyHours: { mon: [{ start: "09:00", end: "12:00" }], tue: [{ start: "09:00", end: "12:00" }], wed: [{ start: "09:00", end: "12:00" }], thu: [{ start: "09:00", end: "12:00" }], fri: [{ start: "09:00", end: "12:00" }], sat: [{ start: "09:00", end: "12:00" }], sun: [{ start: "09:00", end: "12:00" }] },
    blockedDates: [],
  };
  const busy = [{ start: at(D, "10:00"), end: at(D, "10:30") }];
  const open = (cal: AvailabilitySettings) => (availableSlots(cal, busy).get(D) ?? []).map((d) => d.toISOString().slice(11, 16));

  it("keeps the gap before the start and the gap after the end free", () => {
    // 15 before, 30 after, around a busy 10:00–10:30: 09:00 ends 09:30 (+30 = 10:00) is open, 09:15 isn't;
    // 10:45 starts 15 after the busy end and is open, 10:30 isn't.
    expect(open(base)).toEqual(["09:00", "10:45", "11:00", "11:15", "11:30"]);
  });

  it("with no gap before set, uses the gap after on both sides, as before the split", () => {
    expect(open({ ...base, bufferBeforeMinutes: null })).toEqual(["09:00", "11:00", "11:15", "11:30"]);
    const { bufferBeforeMinutes: _, ...old } = base;
    expect(open(old)).toEqual(["09:00", "11:00", "11:15", "11:30"]);
  });
});

let t: TestDb;
let owner: string;
let subAccountId: string;
let calendarId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const visitor = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);
const fail = (p: Promise<unknown>) => p.then(() => "ok", (e: Error & { cause?: { code?: string } }) => e.cause?.code ?? e.message);
const save = async (extra: Record<string, unknown>) => {
  const cal = (await as((tx) => getCalendar(tx, subAccountId, calendarId)))!;
  return as((tx) => updateCalendar(tx, subAccountId, calendarId, { ...cal, ...extra } as Parameters<typeof updateCalendar>[3]));
};
const book = (when: Date, email: string) =>
  visitor((tx) => bookAppointment(tx, calendarId, { startsAt: when.toISOString(), name: "Visitor", email, phone: "", notes: "" }));
const directBook = (when: Date, email: string) =>
  visitor((tx) => tx.execute(sql`select app.book_appointment(${calendarId}, ${when.toISOString()}::timestamptz, ${JSON.stringify({ first_name: "X", email })}::jsonb, '')`));

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  const agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Coach" }));
  calendarId = await as((tx) => createCalendar(tx, { agencyId, subAccountId, userId: owner }, "Strategy call"));
  await save({ minNoticeMinutes: 0, bufferMinutes: 0, slotIntervalMinutes: 60, durationMinutes: 60, weeklyHours: everyDay, timezone: "UTC", maxDaysAhead: 30 });
});

afterAll(async () => {
  await t?.cleanup();
});

describe("gaps before and after on a calendar", () => {
  it("starts with no gap before set; the booking page gets the gap in use", async () => {
    expect((await as((tx) => getCalendar(tx, subAccountId, calendarId)))!.bufferBeforeMinutes).toBeNull();
    await save({ bufferMinutes: 10 });
    expect((await visitor((tx) => getPublicCalendar(tx, calendarId)))!.bufferBeforeMinutes).toBe(10);
    await save({ bufferMinutes: 0, bufferBeforeMinutes: 60 });
    const pub = (await visitor((tx) => getPublicCalendar(tx, calendarId)))!;
    expect([pub.bufferMinutes, pub.bufferBeforeMinutes]).toEqual([0, 60]);
  });

  it("the database keeps the gap before free when visitors book", async () => {
    await book(at(D, "12:00"), "first@example.com");
    // 60 minutes before 13:00 is the 12:00 booking: refused by the booking page check and by the database.
    expect(await fail(book(at(D, "13:00"), "second@example.com"))).toMatch(/isn't available/);
    expect(await fail(directBook(at(D, "13:00"), "second@example.com"))).toBe("23P01");
    // No gap after: 11:00–12:00 ends right as the booking starts, and its own hour before (10:00–11:00) is free.
    expect(await fail(directBook(at(D, "11:00"), "third@example.com"))).toBe("ok");
    // With no gap before set again (and none after), 13:00 is open.
    await save({ bufferBeforeMinutes: "" });
    expect((await as((tx) => getCalendar(tx, subAccountId, calendarId)))!.bufferBeforeMinutes).toBeNull();
    expect(await fail(directBook(at(D, "13:00"), "fourth@example.com"))).toBe("ok");
  });

  it("refuses gaps over 4 hours, in the app and in the database", async () => {
    expect(await fail(save({ bufferBeforeMinutes: 241 }))).toMatch(/under 4 hours/);
    expect(await fail(as((tx) => tx.execute(sql`update calendars set buffer_before_minutes = 300 where id = ${calendarId}`)))).toBe("23514");
  });
});
