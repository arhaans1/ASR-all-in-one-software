import { appointments, withAnon, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  availableSlots,
  bookAppointment,
  bookingLengths,
  createAgency,
  createCalendar,
  createSubAccount,
  getBusyTimes,
  getCalendar,
  getManagedAppointment,
  getPublicCalendar,
  manageToken,
  rescheduleManagedAppointment,
  updateCalendar,
  withLength,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let calendarId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const visitor = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const allDay = { start: "00:00", end: "23:00" };
const DAY = 86_400_000;
const day = (n: number) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);
const at = (ymd: string, hh: number, mm = 0) => new Date(`${ymd}T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:00Z`);
const D = day(3);
const minutes = (a: { startsAt: Date; endsAt: Date }) => (a.endsAt.getTime() - a.startsAt.getTime()) / 60_000;
const row = (id: string) => t.admin.select().from(appointments).where(eq(appointments.id, id)).then((r) => r[0]!);
const book = (when: Date, email: string, durationMinutes?: number) =>
  visitor((tx) => bookAppointment(tx, calendarId, { startsAt: when.toISOString(), name: "Asha Rao", email, phone: "", notes: "", durationMinutes }));
const dbCode = (p: Promise<unknown>) => p.then(() => "ok", (e: { cause?: { code?: string } }) => e.cause?.code ?? String(e));
const save = async (changes: Record<string, unknown>) => {
  const cal = (await as((tx) => getCalendar(tx, subAccountId, calendarId)))!;
  await as((tx) => updateCalendar(tx, subAccountId, calendarId, { ...cal, ...changes }));
  return (await as((tx) => getCalendar(tx, subAccountId, calendarId)))!;
};

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Coach" }));
  calendarId = await as((tx) => createCalendar(tx, { agencyId, subAccountId, userId: owner }, "Strategy call"));
  await save({
    timezone: "UTC",
    durationMinutes: 30,
    slotIntervalMinutes: 30,
    minNoticeMinutes: 0,
    bufferMinutes: 0,
    meetingLink: "none",
    weeklyHours: { mon: [allDay], tue: [allDay], wed: [allDay], thu: [allDay], fri: [allDay], sat: [allDay], sun: [allDay] },
  });
});
afterAll(async () => {
  await t?.cleanup();
});

describe("lengths to choose from", () => {
  it("bookingLengths lists the calendar's own length and the others, shortest first; withLength sets one", () => {
    expect(bookingLengths({ durationMinutes: 60, durationOptions: [90, 30, 60] })).toEqual([30, 60, 90]);
    expect(bookingLengths({ durationMinutes: 45 })).toEqual([45]);
    const cal = { durationMinutes: 30, timezone: "UTC" };
    expect(withLength(cal, 30)).toBe(cal);
    expect(withLength(cal, 90)).toEqual({ durationMinutes: 90, timezone: "UTC" });
    // A longer length fits fewer times in the same hours.
    const base = { durationMinutes: 30, slotIntervalMinutes: 30, bufferMinutes: 0, minNoticeMinutes: 0, maxDaysAhead: 10, timezone: "UTC", weeklyHours: { mon: [{ start: "10:00", end: "11:00" }], tue: [{ start: "10:00", end: "11:00" }], wed: [{ start: "10:00", end: "11:00" }], thu: [{ start: "10:00", end: "11:00" }], fri: [{ start: "10:00", end: "11:00" }], sat: [{ start: "10:00", end: "11:00" }], sun: [{ start: "10:00", end: "11:00" }] }, blockedDates: [] };
    expect(availableSlots(base, []).get(D)?.length).toBe(2);
    expect(availableSlots(withLength(base, 60), []).get(D)?.length).toBe(1);
  });

  it("settings keep up to 4 other lengths, once each and without the calendar's own; the booking page reads them", async () => {
    const saved = await save({ durationOptions: "90, 60 ,30,60" });
    expect(saved.durationOptions).toEqual([60, 90]);
    expect((await visitor((tx) => getPublicCalendar(tx, calendarId)))!.durationOptions).toEqual([60, 90]);
    expect((await save({ durationOptions: "" })).durationOptions).toBeNull();
    await expect(save({ durationOptions: "15, 20, 25, 35, 40" })).rejects.toThrow(/Up to 4/);
    await expect(save({ durationOptions: "2" })).rejects.toThrow(/at least 5/);
    await expect(save({ durationOptions: "60", seatsPerSlot: 5 })).rejects.toThrow(/one booking per time/);
    await save({ durationOptions: [60, 90] });
  });

  it("a visitor books the length they picked; one not on offer is refused, by the app and by the database", async () => {
    const short = await book(at(D, 9), "short@example.com");
    expect(short.durationMinutes).toBe(30);
    expect(minutes(await row(short.appointmentId))).toBe(30);
    const long = await book(at(D, 10), "long@example.com", 90);
    expect(long.durationMinutes).toBe(90);
    expect(minutes(await row(long.appointmentId))).toBe(90);
    // The 90 minutes are taken: 11:00 is inside it, 11:30 is free again.
    await expect(book(at(D, 11), "clash@example.com")).rejects.toThrow(/isn't available/);
    await book(at(D, 11, 30), "after@example.com");

    await expect(book(at(D, 14), "odd@example.com", 45)).rejects.toThrow(/lengths on offer/);
    const direct = (contact: object) =>
      dbCode(visitor((tx) => tx.execute(sql`select app.book_appointment(${calendarId}, ${at(D, 15).toISOString()}::timestamptz, ${JSON.stringify({ first_name: "X", email: "db@example.com", ...contact })}::jsonb, '')`)));
    expect(await direct({ durationMinutes: 45 })).toBe("22023");
    expect(await direct({ durationMinutes: "60; drop table x" })).toBe("22023");
  });

  it("the booking page's busy times and a moved booking keep the booking's own length", async () => {
    const booked = await book(at(D, 16), "move@example.com", 60);
    const busy = await visitor((tx) => getBusyTimes(tx, calendarId, new Date(), new Date(Date.now() + 10 * DAY)));
    expect(busy.some((b) => b.start.getTime() === at(D, 16).getTime() && b.end.getTime() === at(D, 17).getTime())).toBe(true);

    const token = manageToken(booked.appointmentId);
    const appt = (await server((tx) => getManagedAppointment(tx, token)))!;
    const cal = (await visitor((tx) => getPublicCalendar(tx, calendarId)))!;
    const all = await visitor((tx) => getBusyTimes(tx, calendarId, new Date(), new Date(Date.now() + 10 * DAY)));
    // Moved to 18:00, it still takes its hour.
    await server((tx) => rescheduleManagedAppointment(tx, token, at(D, 18).toISOString(), cal, all, appt));
    const moved = await row(booked.appointmentId);
    expect(moved.startsAt.getTime()).toBe(at(D, 18).getTime());
    expect(minutes(moved)).toBe(60);
  });

  it("turning a calendar into a group one drops its other lengths", async () => {
    const saved = await save({ durationOptions: undefined, seatsPerSlot: 4 });
    expect(saved.durationOptions).toBeNull();
    expect((await visitor((tx) => getPublicCalendar(tx, calendarId)))!.durationOptions).toEqual([]);
  });
});
