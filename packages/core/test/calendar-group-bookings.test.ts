import { appointments, withAnon, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  availableSlots,
  bookAppointment,
  countSeats,
  createAgency,
  createCalendar,
  createSubAccount,
  getBusyTimes,
  getCalendar,
  getManagedAppointment,
  getPublicCalendar,
  leaveOut,
  listCalendars,
  manageToken,
  rescheduleManagedAppointment,
  saveCalendarTeam,
  seatsLeft,
  setAppointmentStatus,
  setCalendarSeats,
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
const allWeek = { start: "00:00", end: "23:00" };
const HOUR = 3_600_000;

/** What the booking page works with: the calendar, its bookings and the seats taken. */
async function page() {
  const cal = (await visitor((tx) => getPublicCalendar(tx, calendarId)))!;
  const busy = await visitor((tx) => getBusyTimes(tx, calendarId, new Date(), new Date(Date.now() + 40 * 86_400_000)));
  const withSeats = { ...cal, taken: countSeats(cal, busy) };
  return { cal: withSeats, busy, list: [...availableSlots(withSeats, busy).values()].flat() };
}
const book = (at: Date, name: string, email: string) =>
  visitor((tx) => bookAppointment(tx, calendarId, { startsAt: at.toISOString(), name, email, phone: "", notes: "" })).then((r) => r.appointmentId);
const directBook = (at: Date, email: string) =>
  visitor((tx) => tx.execute(sql`select app.book_appointment(${calendarId}, ${at.toISOString()}::timestamptz, ${JSON.stringify({ first_name: "X", email })}::jsonb, '')`));
const dbCode = (p: Promise<unknown>) => p.then(() => "ok", (e: { cause?: { code?: string } }) => e.cause?.code ?? String(e));

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Yoga Studio" }));
  calendarId = await as((tx) => createCalendar(tx, { agencyId, subAccountId, userId: owner }, "Morning class"));
  const cal = (await as((tx) => getCalendar(tx, subAccountId, calendarId)))!;
  await as((tx) =>
    updateCalendar(tx, subAccountId, calendarId, {
      ...cal,
      durationMinutes: 60,
      slotIntervalMinutes: 60,
      minNoticeMinutes: 0,
      bufferMinutes: 0,
      meetingLink: "none",
      weeklyHours: { mon: [allWeek], tue: [allWeek], wed: [allWeek], thu: [allWeek], fri: [allWeek], sat: [allWeek], sun: [allWeek] },
    }),
  );
});
afterAll(async () => {
  await t?.cleanup();
});

describe("group bookings", () => {
  it("availability: a group time stays open until its seats are taken, and still blocks the times it overlaps", () => {
    const cal = { durationMinutes: 60, slotIntervalMinutes: 30, bufferMinutes: 0, minNoticeMinutes: 0, maxDaysAhead: 2, timezone: "UTC", weeklyHours: {}, blockedDates: [], seatsPerSlot: 3 };
    const day = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    const ten = new Date(`${day}T10:00:00Z`);
    const booking = { start: ten, end: new Date(ten.getTime() + HOUR) };
    const open = { ...cal, dateHours: { [day]: [{ start: "09:00", end: "13:00" }] } };
    const times = (c: typeof open & { taken?: Record<string, number> }, busy: typeof booking[]) => (availableSlots(c, busy).get(day) ?? []).map((d) => d.toISOString().slice(11, 16));

    // Two bookings (and a connected-calendar event for each) at 10:00: 10:00 is still open, 09:30 and 10:30 aren't.
    const busy = [booking, booking, { ...booking }, { ...booking }];
    const taken = countSeats(cal, [booking, booking]);
    expect(taken).toEqual({ [ten.toISOString()]: 2 });
    expect(times({ ...open, taken }, busy)).toEqual(["09:00", "10:00", "11:00", "11:30", "12:00"]);
    expect(seatsLeft({ ...open, taken }, ten)).toBe(1);
    // Full: 10:00 goes too.
    expect(times({ ...open, taken: { [ten.toISOString()]: 3 } }, busy)).toEqual(["09:00", "11:00", "11:30", "12:00"]);
    // A one-booking-per-time calendar ignores seats.
    expect(times({ ...open, seatsPerSlot: 1, taken }, [booking])).toEqual(["09:00", "11:00", "11:30", "12:00"]);
    expect(seatsLeft({ seatsPerSlot: 1 }, ten)).toBeNull();
    // Moving one booking out of a group time gives a seat back; the last one frees the time.
    expect(leaveOut({ ...open, taken }, busy, booking).cal.taken).toEqual({ [ten.toISOString()]: 1 });
    const last = leaveOut({ ...open, taken: { [ten.toISOString()]: 1 } }, [booking], booking);
    expect([last.cal.taken, last.busy]).toEqual([{}, []]);
  });

  it("settings: seats need a one-person calendar and no per-booking meeting link", async () => {
    const cal = (await as((tx) => getCalendar(tx, subAccountId, calendarId)))!;
    await expect(as((tx) => updateCalendar(tx, subAccountId, calendarId, { ...cal, seatsPerSlot: 3, meetingLink: "google_meet" }))).rejects.toThrow("shared link in Location");
    await expect(as((tx) => setCalendarSeats(tx, subAccountId, calendarId, 0))).rejects.toThrow("At least 1");
    await as((tx) => updateCalendar(tx, subAccountId, calendarId, { ...cal, seatsPerSlot: 3 }));
    expect((await as((tx) => listCalendars(tx, subAccountId)))[0]).toMatchObject({ seatsPerSlot: 3 });
    // Left out = unchanged, but a meeting link still isn't allowed.
    await expect(as((tx) => updateCalendar(tx, subAccountId, calendarId, { ...cal, seatsPerSlot: undefined, meetingLink: "zoom" }))).rejects.toThrow("own meeting link");
    await expect(as((tx) => saveCalendarTeam(tx, { agencyId, subAccountId }, calendarId, { kind: "round_robin", members: [{ userId: owner }] }))).rejects.toThrow("one-person calendars");
    expect((await visitor((tx) => getPublicCalendar(tx, calendarId)))!).toMatchObject({ kind: "single", seatsPerSlot: 3 });
  });

  it("visitors share a time up to the seats; a full time, another overlapping time and a second seat for one person are refused", async () => {
    const { list } = await page();
    // A time with open times 2 and 4 hours later too (the reschedule test books those), whatever the time of day.
    const open = new Set(list.map((s) => s.getTime()));
    const at = list.find((s) => s.getTime() > Date.now() + 2 * 86_400_000 && open.has(s.getTime() + 2 * HOUR) && open.has(s.getTime() + 4 * HOUR))!;
    await book(at, "Asha One", "asha@example.com");
    expect(seatsLeft((await page()).cal, at)).toBe(2);
    await expect(book(at, "Asha Again", "ASHA@example.com")).rejects.toThrow("already booked this time");
    await book(at, "Bala Two", "bala@example.com");
    const third = await book(at, "Chitra Three", "chitra@example.com");

    const full = await page();
    expect(seatsLeft(full.cal, at)).toBe(0);
    expect(full.list.some((s) => s.getTime() === at.getTime())).toBe(false);
    await expect(book(at, "Dev Four", "dev@example.com")).rejects.toThrow("isn't available");
    // The database refuses it too, as it does a time that overlaps the class without matching it.
    expect(await dbCode(directBook(at, "dev@example.com"))).toBe("23P01");
    expect(await dbCode(directBook(new Date(at.getTime() + HOUR / 2), "dev@example.com"))).toBe("23P01");
    expect((await t.admin.select().from(appointments).where(eq(appointments.calendarId, calendarId))).map((a) => a.sharedSlot)).toEqual([true, true, true]);

    // A cancelled seat can be taken again; putting the cancelled booking back once the time is full again is refused.
    await as((tx) => setAppointmentStatus(tx, subAccountId, third, "cancelled"));
    expect(seatsLeft((await page()).cal, at)).toBe(1);
    await book(at, "Dev Four", "dev@example.com");
    await expect(as((tx) => setAppointmentStatus(tx, subAccountId, third, "booked"))).rejects.toThrow("taken by another booking");
    // Fewer seats than a coming time already has isn't allowed.
    await expect(as((tx) => setCalendarSeats(tx, subAccountId, calendarId, 2))).rejects.toThrow("already has 3 bookings");
  });

  it("the visitor's reschedule link moves one seat to a time with room, not into a full one", async () => {
    const [mine] = await t.admin.select().from(appointments).where(eq(appointments.status, "booked")).limit(1);
    const token = manageToken(mine!.id);
    const appt = (await server((tx) => getManagedAppointment(tx, token)))!;
    const s = await page();
    // Its own (full) class: one seat is given back for the move, so it shows as open with 1 left.
    const left = leaveOut(s.cal, s.busy, { start: appt.startsAt, end: appt.endsAt });
    expect(seatsLeft(left.cal, appt.startsAt)).toBe(1);

    const later = new Date(appt.startsAt.getTime() + 2 * HOUR);
    await book(later, "Esha", "esha@example.com");
    await book(later, "Farah", "farah@example.com");
    await book(later, "Gita", "gita@example.com");
    const s2 = await page();
    await expect(server((tx) => rescheduleManagedAppointment(tx, token, later.toISOString(), s2.cal, s2.busy, appt))).rejects.toThrow("isn't available");
    // The database refuses a full time even if asked directly.
    expect((await server((tx) => tx.execute<{ r: string }>(sql`select app.reschedule_appointment_public(${mine!.id}::uuid, ${later.toISOString()}::timestamptz, null) as r`)))[0]!.r).toBe("taken");

    const room = new Date(appt.startsAt.getTime() + 4 * HOUR);
    await book(room, "Hari", "hari@example.com");
    await server((tx) => rescheduleManagedAppointment(tx, token, room.toISOString(), s2.cal, s2.busy, appt));
    const s3 = await page();
    expect(seatsLeft(s3.cal, room)).toBe(1);
    expect(seatsLeft(s3.cal, appt.startsAt)).toBe(1);
  });
});
