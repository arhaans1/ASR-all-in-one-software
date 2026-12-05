import { appointments, subAccountMembers, withAnon, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { collectiveAvailableSlots, everyoneFreeAt } from "../src/availability";
import {
  bookAppointment,
  createAgency,
  createCalendar,
  createSubAccount,
  getCalendar,
  getManagedAppointment,
  getPublicCalendar,
  getTeamBusy,
  manageToken,
  rescheduleManagedAppointment,
  saveCalendarTeam,
  teamMembers,
  updateCalendar,
  type WeeklyHours,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let asha: string;
let ravi: string;
let agencyId: string;
let subAccountId: string;
let collectiveId: string;
let roundRobinId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const visitor = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const allDay = { start: "00:00", end: "23:45" };
const everyDay: WeeklyHours = { mon: [allDay], tue: [allDay], wed: [allDay], thu: [allDay], fri: [allDay], sat: [allDay], sun: [allDay] };

const newCalendar = async (name: string) => {
  const id = await as(owner, (tx) => createCalendar(tx, { agencyId, subAccountId, userId: owner }, name));
  const cal = (await as(owner, (tx) => getCalendar(tx, subAccountId, id)))!;
  await as(owner, (tx) => updateCalendar(tx, subAccountId, id, { ...cal, durationMinutes: 60, minNoticeMinutes: 0, bufferMinutes: 0, slotIntervalMinutes: 30, weeklyHours: everyDay }));
  return id;
};

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  asha = await t.createUser("asha@example.com");
  ravi = await t.createUser("ravi@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await t.admin.insert(subAccountMembers).values([
    { subAccountId, agencyId, userId: asha, role: "user", modules: ["calendars"] },
    { subAccountId, agencyId, userId: ravi, role: "user", modules: ["calendars"] },
  ]);
  collectiveId = await newCalendar("Treatment planning");
  roundRobinId = await newCalendar("Free consultation");
  await as(owner, (tx) => saveCalendarTeam(tx, { agencyId, subAccountId }, roundRobinId, { kind: "round_robin", members: [{ userId: asha }] }));
});

afterAll(async () => {
  await t?.cleanup();
});

const day = (offset: number, hhmm: string) => {
  const d = new Date(Date.now() + offset * 86_400_000);
  return new Date(`${d.toISOString().slice(0, 10)}T${hhmm}:00+05:30`);
};
const book = (calendarId: string, at: Date, name: string) =>
  visitor((tx) => bookAppointment(tx, calendarId, { startsAt: at.toISOString(), name, email: `${name.toLowerCase().replace(/\W+/g, ".")}@example.com`, phone: "", notes: "" }));
const load = async (calendarId: string) => {
  const cal = (await visitor((tx) => getPublicCalendar(tx, calendarId)))!;
  return { cal, team: teamMembers(cal, await visitor((tx) => getTeamBusy(tx, calendarId, new Date(), new Date(Date.now() + 10 * 86_400_000)))) };
};

describe("collective availability (pure)", () => {
  const cal = { durationMinutes: 60, slotIntervalMinutes: 60, bufferMinutes: 0, minNoticeMinutes: 0, maxDaysAhead: 3, timezone: "UTC", weeklyHours: {}, blockedDates: [] };
  const now = new Date("2026-12-07T00:00:00Z"); // a Monday
  const a = { id: "a", weeklyHours: { mon: [{ start: "09:00", end: "13:00" }] }, busy: [{ start: new Date("2026-12-07T10:00:00Z"), end: new Date("2026-12-07T11:00:00Z") }] };
  const b = { id: "b", weeklyHours: { mon: [{ start: "10:00", end: "14:00" }] }, busy: [] };

  it("a time is open only when every member is free, in their own hours", () => {
    expect(collectiveAvailableSlots(cal, [a, b], [], now).get("2026-12-07")!.map((d) => d.toISOString().slice(11, 16))).toEqual(["11:00", "12:00"]);
    expect(everyoneFreeAt(cal, [a, b], [], new Date("2026-12-07T11:00:00Z"), now)).toBe(true);
    expect(everyoneFreeAt(cal, [a, b], [], new Date("2026-12-07T10:00:00Z"), now)).toBe(false); // a is busy
    expect(everyoneFreeAt(cal, [a, b], [], new Date("2026-12-07T09:00:00Z"), now)).toBe(false); // b isn't working yet
    // Busy for the whole calendar (its own bookings, a connected calendar) blocks everyone.
    expect(everyoneFreeAt(cal, [a, b], [{ start: new Date("2026-12-07T11:00:00Z"), end: new Date("2026-12-07T12:00:00Z") }], new Date("2026-12-07T11:00:00Z"), now)).toBe(false);
  });

  it("no team, no times", () => {
    expect(collectiveAvailableSlots(cal, [], [], now).size).toBe(0);
    expect(everyoneFreeAt(cal, [], [], new Date("2026-12-07T11:00:00Z"), now)).toBe(false);
  });
});

describe("collective calendars", () => {
  it("needs at least two people", async () => {
    await expect(as(owner, (tx) => saveCalendarTeam(tx, { agencyId, subAccountId }, collectiveId, { kind: "collective", members: [{ userId: asha }] }))).rejects.toThrow("at least two");
    await as(owner, (tx) => saveCalendarTeam(tx, { agencyId, subAccountId }, collectiveId, { kind: "collective", members: [{ userId: asha }, { userId: ravi }] }));
    const cal = (await visitor((tx) => getPublicCalendar(tx, collectiveId)))!;
    expect(cal.kind).toBe("collective");
    expect(cal.members).toHaveLength(2);
    expect(JSON.stringify(cal.members)).not.toContain(asha); // only opaque member ids reach visitors
  });

  it("a booking is with the whole team: it blocks the calendar, and each member on their other calendars", async () => {
    const at = day(2, "11:00");
    const { appointmentId } = await book(collectiveId, at, "Visitor One");
    const [row] = await t.admin.select({ u: appointments.assignedUserId, source: appointments.source }).from(appointments).where(eq(appointments.id, appointmentId));
    expect(row!.u).toBeNull(); // who attends is the calendar's team
    await expect(book(collectiveId, at, "Visitor Two")).rejects.toThrow("isn't available");

    // Asha is the round-robin calendar's only member, and she's in the collective meeting.
    const busy = await visitor((tx) => getTeamBusy(tx, roundRobinId, new Date(), new Date(Date.now() + 5 * 86_400_000)));
    expect([...busy.values()].flat().map((b) => b.start.getTime())).toContain(at.getTime());
    await expect(book(roundRobinId, at, "Visitor Three")).rejects.toThrow("isn't available");
    await expect(book(roundRobinId, new Date(at.getTime() + 30 * 60_000), "Visitor Four")).rejects.toThrow("isn't available"); // overlaps
    await book(roundRobinId, new Date(at.getTime() + 60 * 60_000), "Visitor Five"); // right after: fine
  });

  it("a member's other booking closes the time, also in the database when the page is stale", async () => {
    const at = day(3, "15:00");
    await book(roundRobinId, at, "Asha Busy");
    const { cal, team } = await load(collectiveId);
    expect(everyoneFreeAt(cal, team, [], at)).toBe(false);
    await expect(book(collectiveId, at, "Too Late")).rejects.toThrow("isn't available");
    // Straight to the database, skipping the page's check: refused all the same.
    const contact = JSON.stringify({ first_name: "Stale", last_name: "", email: "stale@example.com", phone: "", answers: [] });
    await expect(visitor((tx) => tx.execute(sql`select app.book_collective_appointment(${collectiveId}, ${at.toISOString()}::timestamptz, ${contact}::jsonb, '')`))).rejects.toMatchObject({ cause: { code: "23P01" } });
    // Ravi alone is free then, but everyone has to be.
    expect(team.find((m) => m.busy.some((b) => b.start.getTime() === at.getTime()))).toBeTruthy();
  });

  it("a visitor can move it only to a time the whole team is free", async () => {
    const { appointmentId } = await book(collectiveId, day(5, "12:00"), "Mover");
    const token = manageToken(appointmentId);
    const appt = (await server((tx) => getManagedAppointment(tx, token)))!;
    // Half an hour later overlaps the booking's own time, which doesn't count.
    let { cal, team } = await load(collectiveId);
    await server((tx) => rescheduleManagedAppointment(tx, token, day(5, "12:30").toISOString(), cal, [], appt, team));

    // Asha is booked elsewhere at 16:00: the move is refused, by the check and by the database.
    const blocked = day(5, "16:00");
    await book(roundRobinId, blocked, "Elsewhere");
    const moved = (await server((tx) => getManagedAppointment(tx, token)))!;
    ({ cal, team } = await load(collectiveId));
    await expect(server((tx) => rescheduleManagedAppointment(tx, token, blocked.toISOString(), cal, [], moved, team))).rejects.toThrow("isn't available");
    const [db] = await server((tx) => tx.execute<{ r: string }>(sql`select app.reschedule_appointment_public(${appointmentId}::uuid, ${blocked.toISOString()}::timestamptz, null::uuid[]) as r`));
    expect(db!.r).toBe("taken");
    const [row] = await t.admin.select({ s: appointments.startsAt }).from(appointments).where(eq(appointments.id, appointmentId));
    expect(row!.s.getTime()).toBe(day(5, "12:30").getTime());
  });
});
