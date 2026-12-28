import { appointments, subAccountMembers, withAnon, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  bookAppointment,
  createAgency,
  createCalendar,
  createSubAccount,
  getCalendar,
  getManagedAppointment,
  getPublicCalendar,
  getTeamBusy,
  listAppointments,
  listCalendarMembers,
  listHostCandidates,
  manageToken,
  membersFreeAt,
  rescheduleManagedAppointment,
  saveCalendarTeam,
  setCalendarBookingQuestions,
  teamAvailableSlots,
  teamMembers,
  updateCalendar,
  type WeeklyHours,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let asha: string;
let ravi: string;
let stranger: string;
let agencyId: string;
let subAccountId: string;
let calendarId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const visitor = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const allDay = { start: "00:00", end: "23:45" };
const everyDay: WeeklyHours = { mon: [allDay], tue: [allDay], wed: [allDay], thu: [allDay], fri: [allDay], sat: [allDay], sun: [allDay] };

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  asha = await t.createUser("asha@example.com");
  ravi = await t.createUser("ravi@example.com");
  stranger = await t.createUser("stranger@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await t.admin.insert(subAccountMembers).values([
    { subAccountId, agencyId, userId: asha, role: "user", modules: ["calendars"] },
    { subAccountId, agencyId, userId: ravi, role: "user", modules: ["calendars"] },
  ]);
  calendarId = await as(owner, (tx) => createCalendar(tx, { agencyId, subAccountId, userId: owner }, "Free consultation"));
  const cal = (await as(owner, (tx) => getCalendar(tx, subAccountId, calendarId)))!;
  await as(owner, (tx) => updateCalendar(tx, subAccountId, calendarId, { ...cal, minNoticeMinutes: 0, bufferMinutes: 0, slotIntervalMinutes: 30, weeklyHours: everyDay }));
});

afterAll(async () => {
  await t?.cleanup();
});

const day = (offset: number, hhmm: string) => {
  const d = new Date(Date.now() + offset * 86_400_000);
  return new Date(`${d.toISOString().slice(0, 10)}T${hhmm}:00+05:30`);
};
const book = (at: Date, name: string) => visitor((tx) => bookAppointment(tx, calendarId, { startsAt: at.toISOString(), name, email: `${name.toLowerCase().replace(/\W+/g, ".")}@example.com`, phone: "", notes: "" }));
const assignee = async (id: string) => (await t.admin.select({ u: appointments.assignedUserId }).from(appointments).where(eq(appointments.id, id)))[0]!.u;

describe("team availability (pure)", () => {
  it("a time is open when any member is free, in their own hours", () => {
    const cal = { durationMinutes: 60, slotIntervalMinutes: 60, bufferMinutes: 0, minNoticeMinutes: 0, maxDaysAhead: 3, timezone: "UTC", weeklyHours: {}, blockedDates: [] };
    const now = new Date("2026-12-07T00:00:00Z"); // a Monday
    const a = { id: "a", weeklyHours: { mon: [{ start: "09:00", end: "11:00" }] }, busy: [{ start: new Date("2026-12-07T09:00:00Z"), end: new Date("2026-12-07T10:00:00Z") }] };
    const b = { id: "b", weeklyHours: { mon: [{ start: "10:00", end: "12:00" }] }, busy: [] };
    expect(teamAvailableSlots(cal, [a, b], [], now).get("2026-12-07")!.map((d) => d.toISOString().slice(11, 16))).toEqual(["10:00", "11:00"]);
    expect(membersFreeAt(cal, [a, b], [], new Date("2026-12-07T10:00:00Z"), now)).toEqual(["a", "b"]);
    expect(membersFreeAt(cal, [a, b], [], new Date("2026-12-07T09:00:00Z"), now)).toEqual([]);
    // Calendar-wide busy (e.g. the connected Google calendar) blocks everyone.
    expect(membersFreeAt(cal, [a, b], [{ start: new Date("2026-12-07T10:00:00Z"), end: new Date("2026-12-07T11:00:00Z") }], new Date("2026-12-07T10:00:00Z"), now)).toEqual([]);
  });
});

describe("round-robin calendars", () => {
  it("only the client's team (and people already on its calendars) can be members, and a team needs someone", async () => {
    expect((await as(owner, (tx) => listHostCandidates(tx, subAccountId))).map((c) => c.email).sort()).toEqual(["asha@example.com", "owner@example.com", "ravi@example.com"]);
    await expect(as(owner, (tx) => saveCalendarTeam(tx, { agencyId, subAccountId }, calendarId, { kind: "round_robin", members: [] }))).rejects.toThrow("at least one");
    await expect(as(owner, (tx) => saveCalendarTeam(tx, { agencyId, subAccountId }, calendarId, { kind: "round_robin", members: [{ userId: stranger }] }))).rejects.toThrow("must be on this client's team");
    // A team member without admin rights can't change the team.
    await expect(as(asha, (tx) => saveCalendarTeam(tx, { agencyId, subAccountId }, calendarId, { kind: "round_robin", members: [{ userId: asha }] }))).rejects.toThrow("Only admins");
  });

  it("shares bookings out by priority, lets two members be booked at once, and is full when everyone is", async () => {
    await as(owner, (tx) => saveCalendarTeam(tx, { agencyId, subAccountId }, calendarId, { kind: "round_robin", members: [{ userId: ravi, priority: 2 }, { userId: asha, priority: 1 }] }));
    expect((await as(owner, (tx) => listCalendarMembers(tx, calendarId))).map((m) => m.email)).toEqual(["asha@example.com", "ravi@example.com"]);
    const cal = (await visitor((tx) => getPublicCalendar(tx, calendarId)))!;
    expect(cal.kind).toBe("round_robin");
    expect(cal.members).toHaveLength(2);
    expect(JSON.stringify(cal.members)).not.toContain(asha); // only opaque member ids reach visitors

    const at = day(2, "11:00");
    const first = await book(at, "Visitor One");
    expect(await assignee(first.appointmentId)).toBe(asha); // high priority
    const second = await book(at, "Visitor Two");
    expect(await assignee(second.appointmentId)).toBe(ravi); // Asha is busy, Ravi takes the same time
    await expect(book(at, "Visitor Three")).rejects.toThrow("isn't available");

    // Asha is busy at that time on every calendar, so other times go to her first again.
    const busy = await visitor((tx) => getTeamBusy(tx, calendarId, new Date(), new Date(Date.now() + 5 * 86_400_000)));
    expect([...busy.values()].map((b) => b.length).sort()).toEqual([1, 1]);
    const later = await book(day(2, "15:00"), "Visitor Four");
    expect(await assignee(later.appointmentId)).toBe(asha);
    const rows = await as(owner, (tx) => listAppointments(tx, subAccountId, { from: new Date(), to: new Date(Date.now() + 5 * 86_400_000) }));
    expect(rows.map((r) => r.assignedName).sort()).toEqual(["asha", "asha", "ravi"]);
    const notes = await t.admin.execute<{ body: string }>(sql`select body from contact_notes where body like 'Booked%' order by created_at limit 1`);
    expect(notes[0]!.body).toContain(" with asha");
  });

  it("equal distribution goes to whoever has had the fewest bookings; members' own hours count", async () => {
    // Ravi only works Sundays; Asha the calendar's hours.
    await as(owner, (tx) =>
      saveCalendarTeam(tx, { agencyId, subAccountId }, calendarId, {
        kind: "round_robin",
        distribution: "equal",
        members: [{ userId: asha, priority: 1 }, { userId: ravi, priority: 3, weeklyHours: { sun: [allDay] } }],
      }),
    );
    const cal = (await visitor((tx) => getPublicCalendar(tx, calendarId)))!;
    const team = teamMembers(cal, await visitor((tx) => getTeamBusy(tx, calendarId, new Date(), new Date(Date.now() + 10 * 86_400_000))));
    // Find a Sunday and a weekday a few days ahead.
    const pick = (wantSunday: boolean) => {
      for (let i = 3; i < 10; i++) {
        const d = day(i, "10:00");
        if ((new Date(d.getTime() + 5.5 * 3_600_000).getUTCDay() === 0) === wantSunday) return d;
      }
      throw new Error("no day");
    };
    const sunday = pick(true);
    const weekday = pick(false);
    expect(membersFreeAt(cal, team, [], weekday).length).toBe(1); // only Asha
    expect(membersFreeAt(cal, team, [], sunday).length).toBe(2);
    // Asha has more bookings on this calendar, so on Sunday Ravi gets it despite lower priority.
    const sun = await book(sunday, "Sunday Visitor");
    expect(await assignee(sun.appointmentId)).toBe(ravi);
    const wk = await book(weekday, "Weekday Visitor");
    expect(await assignee(wk.appointmentId)).toBe(asha);
  });

  it("a visitor's move keeps the same person when they're free, else another member takes it", async () => {
    await as(owner, (tx) => saveCalendarTeam(tx, { agencyId, subAccountId }, calendarId, { kind: "round_robin", members: [{ userId: asha, priority: 1 }, { userId: ravi, priority: 2 }] }));
    const { appointmentId } = await book(day(6, "12:00"), "Mover");
    const was = await assignee(appointmentId);
    const token = manageToken(appointmentId);
    const appt = (await server((tx) => getManagedAppointment(tx, token)))!;
    const load = async () => {
      const cal = (await visitor((tx) => getPublicCalendar(tx, calendarId)))!;
      return { cal, team: teamMembers(cal, await visitor((tx) => getTeamBusy(tx, calendarId, new Date(), new Date(Date.now() + 10 * 86_400_000)))) };
    };
    // Half an hour later overlaps the booking's own time, which doesn't count.
    let { cal, team } = await load();
    await server((tx) => rescheduleManagedAppointment(tx, token, day(6, "12:30").toISOString(), cal, [], appt, team));
    expect(await assignee(appointmentId)).toBe(was);

    // The same person is busy at the new time: the other member takes it.
    const other = await book(day(6, "16:00"), "Blocker");
    expect(await assignee(other.appointmentId)).toBe(was);
    const moved = (await server((tx) => getManagedAppointment(tx, token)))!;
    ({ cal, team } = await load());
    await server((tx) => rescheduleManagedAppointment(tx, token, day(6, "16:00").toISOString(), cal, [], moved, team));
    expect(await assignee(appointmentId)).not.toBe(was);
  });

  it("back to one person: bookings no longer overlap on the calendar", async () => {
    // Not 10:00: the Sunday test above books 10:00 on a day 3-9 days ahead, which can be this one.
    await as(owner, (tx) => saveCalendarTeam(tx, { agencyId, subAccountId }, calendarId, { kind: "single", members: [] }));
    expect(await as(owner, (tx) => listCalendarMembers(tx, calendarId))).toEqual([]);
    const at = day(8, "18:00");
    await book(at, "Solo One");
    await expect(book(at, "Solo Two")).rejects.toThrow("isn't available");
  });

  it("a team booking keeps the answers to the booking questions", async () => {
    await as(owner, (tx) => saveCalendarTeam(tx, { agencyId, subAccountId }, calendarId, { kind: "round_robin", members: [{ userId: asha, priority: 1 }] }));
    await as(owner, (tx) => setCalendarBookingQuestions(tx, subAccountId, calendarId, [{ id: "goal", label: "What's your goal?", kind: "text", required: true }]));
    const at = day(9, "19:00");
    const { appointmentId } = await visitor((tx) => bookAppointment(tx, calendarId, { startsAt: at.toISOString(), name: "Team Q", email: "teamq@example.com", phone: "", notes: "", answers: { goal: "Straighter teeth" } }));
    const [row] = await t.admin.select({ answers: appointments.answers, u: appointments.assignedUserId }).from(appointments).where(eq(appointments.id, appointmentId));
    expect(row).toEqual({ answers: [{ id: "goal", label: "What's your goal?", value: "Straighter teeth" }], u: asha });
    await expect(visitor((tx) => bookAppointment(tx, calendarId, { startsAt: day(9, "20:00").toISOString(), name: "No Answer", email: "na@example.com", phone: "", notes: "" }))).rejects.toThrow("Please answer: What's your goal?");
  });
});
