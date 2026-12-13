import { appointments, withAnon, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  availableSlots,
  bookAppointment,
  bookAppointmentForContact,
  createAgency,
  createCalendar,
  createSubAccount,
  DAY_FULL_MESSAGE,
  getBusyTimes,
  getCalendar,
  getManagedAppointment,
  getPublicCalendar,
  manageToken,
  openOwnDay,
  rescheduleManagedAppointment,
  updateCalendar,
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
const at = (ymd: string, hh: number) => new Date(`${ymd}T${String(hh).padStart(2, "0")}:00:00Z`);
const D = day(3);
const E = day(4);

async function page() {
  const cal = (await visitor((tx) => getPublicCalendar(tx, calendarId)))!;
  const busy = await visitor((tx) => getBusyTimes(tx, calendarId, new Date(), new Date(Date.now() + 40 * DAY)));
  return { cal, busy, slots: availableSlots(cal, busy) };
}
const book = (when: Date, name: string, email: string) =>
  visitor((tx) => bookAppointment(tx, calendarId, { startsAt: when.toISOString(), name, email, phone: "", notes: "" })).then((r) => r.appointmentId);
const directBook = (when: Date, email: string) =>
  visitor((tx) => tx.execute(sql`select app.book_appointment(${calendarId}, ${when.toISOString()}::timestamptz, ${JSON.stringify({ first_name: "X", email })}::jsonb, '')`));
const dbCode = (p: Promise<unknown>) => p.then(() => "ok", (e: { cause?: { code?: string } }) => e.cause?.code ?? String(e));

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Coach" }));
  calendarId = await as((tx) => createCalendar(tx, { agencyId, subAccountId, userId: owner }, "Strategy call"));
  const cal = (await as((tx) => getCalendar(tx, subAccountId, calendarId)))!;
  await as((tx) =>
    updateCalendar(tx, subAccountId, calendarId, {
      ...cal,
      timezone: "UTC",
      durationMinutes: 60,
      slotIntervalMinutes: 60,
      minNoticeMinutes: 0,
      bufferMinutes: 0,
      meetingLink: "none",
      maxPerDay: 2,
      weeklyHours: { mon: [allDay], tue: [allDay], wed: [allDay], thu: [allDay], fri: [allDay], sat: [allDay], sun: [allDay] },
    }),
  );
});
afterAll(async () => {
  await t?.cleanup();
});

describe("most bookings a day", () => {
  it("availability: full days have no open times, and a booking being moved reopens its own day", () => {
    const cal = { durationMinutes: 60, slotIntervalMinutes: 60, bufferMinutes: 0, minNoticeMinutes: 0, maxDaysAhead: 10, timezone: "UTC", weeklyHours: { mon: [allDay], tue: [allDay], wed: [allDay], thu: [allDay], fri: [allDay], sat: [allDay], sun: [allDay] }, blockedDates: [], fullDays: [D] };
    const slots = availableSlots(cal, []);
    expect(slots.has(D)).toBe(false);
    expect(slots.has(E)).toBe(true);
    expect(openOwnDay(cal, at(D, 10)).fullDays).toEqual([]);
    expect(openOwnDay(cal, at(E, 10)).fullDays).toEqual([D]);
  });

  it("the setting saves, checks its range and clears with empty", async () => {
    expect((await as((tx) => getCalendar(tx, subAccountId, calendarId)))!.maxPerDay).toBe(2);
    const cal = (await as((tx) => getCalendar(tx, subAccountId, calendarId)))!;
    await expect(as((tx) => updateCalendar(tx, subAccountId, calendarId, { ...cal, maxPerDay: 101 }))).rejects.toThrow();
    await as((tx) => updateCalendar(tx, subAccountId, calendarId, { ...cal, maxPerDay: "" as unknown as null }));
    expect((await as((tx) => getCalendar(tx, subAccountId, calendarId)))!.maxPerDay).toBeNull();
    // Left out = unchanged.
    await as((tx) => updateCalendar(tx, subAccountId, calendarId, { ...cal, maxPerDay: 2 }));
    const { maxPerDay: _left, ...rest } = cal;
    await as((tx) => updateCalendar(tx, subAccountId, calendarId, rest));
    expect((await as((tx) => getCalendar(tx, subAccountId, calendarId)))!.maxPerDay).toBe(2);
  });

  it("visitors fill a day, then the booking page leaves it out and the database refuses more", async () => {
    await book(at(D, 9), "Asha", "asha@example.com");
    expect((await page()).cal.fullDays).toEqual([]);
    expect((await page()).slots.get(D)?.length).toBeGreaterThan(0);
    await book(at(D, 11), "Bina", "bina@example.com");
    const p = await page();
    expect(p.cal.fullDays).toEqual([D]);
    expect(p.slots.has(D)).toBe(false);
    expect(p.slots.has(E)).toBe(true);
    // Through the booking page's own check, and straight at the database (a page loaded before the day filled up).
    await expect(book(at(D, 14), "Chitra", "chitra@example.com")).rejects.toThrow("isn't available");
    expect(await dbCode(directBook(at(D, 15), "dev@example.com"))).toBe("P0007");
    // Another day is fine.
    await book(at(E, 9), "Dev", "dev@example.com");
  });

  it("a stale page gets the day-full message", async () => {
    const p = await page();
    const stale = { ...p.cal, fullDays: [] };
    const start = at(D, 16);
    expect(availableSlots(stale, p.busy).get(D)?.some((s) => s.getTime() === start.getTime())).toBe(true);
    // bookAppointment re-reads the calendar (with its full days), so the stale page's time is refused before the database.
    await expect(book(start, "Esha", "esha@example.com")).rejects.toThrow("isn't available");
  });

  it("the team can still book over it", async () => {
    const [first] = await t.admin.select({ contactId: appointments.contactId }).from(appointments).where(eq(appointments.calendarId, calendarId)).limit(1);
    const id = await as((tx) => bookAppointmentForContact(tx, { subAccountId, userId: owner }, { calendarId, contactId: first!.contactId!, startsAt: at(D, 18), sendConfirmation: false }));
    expect(id).toBeTruthy();
    const [n] = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.appointments where calendar_id = ${calendarId} and status = 'booked' and (starts_at at time zone 'UTC')::date = ${D}::date`);
    expect(n!.n).toBe(3);
  });

  it("the visitor's move can't go into a full day, but can move within its own day or to a free one", async () => {
    const [row] = await t.admin.select({ id: appointments.id }).from(appointments).where(eq(appointments.startsAt, at(E, 9)));
    const token = manageToken(row!.id);
    const appt = (await server((tx) => getManagedAppointment(tx, token)))!;
    const p = await page();
    // Into the full day: the page's own check, then the database for a page that didn't know.
    await expect(server((tx) => rescheduleManagedAppointment(tx, token, at(D, 20).toISOString(), p.cal, p.busy, appt))).rejects.toThrow("isn't available");
    await expect(server((tx) => rescheduleManagedAppointment(tx, token, at(D, 20).toISOString(), { ...p.cal, fullDays: [] }, p.busy, appt))).rejects.toThrow(DAY_FULL_MESSAGE);
    // Fill E to the limit with this booking in it: moving within E still works.
    await book(at(E, 12), "Farah", "farah@example.com");
    const q = await page();
    expect(q.cal.fullDays).toEqual([D, E]);
    await server((tx) => rescheduleManagedAppointment(tx, token, at(E, 15).toISOString(), q.cal, q.busy, appt));
    const moved = (await server((tx) => getManagedAppointment(tx, token)))!;
    expect(moved.startsAt.toISOString()).toBe(at(E, 15).toISOString());
    // And on to a free day.
    const r = await page();
    await server((tx) => rescheduleManagedAppointment(tx, token, at(day(5), 10).toISOString(), r.cal, r.busy, moved));
    expect((await page()).cal.fullDays).toEqual([D]);
  });

  it("a paid hold that becomes booked isn't checked again; the host's own changes aren't checked at all", async () => {
    // The day is full (3 with the team's booking); status changes and app_service moves without the visitor flag pass.
    const [row] = await t.admin.select({ id: appointments.id }).from(appointments).where(eq(appointments.startsAt, at(D, 9)));
    await t.admin.execute(sql`update public.appointments set status = 'pending_payment' where id = ${row!.id}`);
    await t.admin.execute(sql`update public.appointments set status = 'booked' where id = ${row!.id}`);
    const [other] = await t.admin.select({ id: appointments.id }).from(appointments).where(eq(appointments.startsAt, at(day(5), 10)));
    await t.admin.execute(sql`update public.appointments set starts_at = ${at(D, 21).toISOString()}::timestamptz, ends_at = ${at(D, 22).toISOString()}::timestamptz where id = ${other!.id}`);
    // With the visitor flag on, the same move into a full day is refused.
    const code = await dbCode(
      t.admin.transaction(async (tx) => {
        await tx.execute(sql`select set_config('app.booking_limits', 'on', true)`);
        await tx.execute(sql`update public.appointments set starts_at = ${at(D, 6).toISOString()}::timestamptz, ends_at = ${at(D, 7).toISOString()}::timestamptz where starts_at = ${at(E, 12).toISOString()}::timestamptz`);
      }),
    );
    expect(code).toBe("P0007");
  });

  it("no limit: nothing is full", async () => {
    const cal = (await as((tx) => getCalendar(tx, subAccountId, calendarId)))!;
    await as((tx) => updateCalendar(tx, subAccountId, calendarId, { ...cal, maxPerDay: null }));
    const p = await page();
    expect(p.cal.fullDays).toEqual([]);
    expect(p.slots.has(D)).toBe(true);
    await book(at(D, 13), "Gita", "gita@example.com");
  });
});
