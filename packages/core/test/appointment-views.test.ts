import { appointments, calendars, contactNotes, contacts, memberships, profiles, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { and, desc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  appointmentReport,
  appointmentsCsvRows,
  createAgency,
  createCalendar,
  createSubAccount,
  dashboardAppointments,
  gridBounds,
  gridDays,
  listAppointments,
  listRangeBounds,
  minutesInZone,
  parseCalendarViewParams,
  parseListParams,
  rescheduleAppointment,
  runCustomReport,
  searchAppointments,
  setAppointmentStatus,
  shiftDate,
  teamReport,
} from "../src";

let t: TestDb;
let owner: string;
let asha: string;
let agencyId: string;
let subAccountId: string;
let consult: string;
let demo: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const ist = (ymd: string, hhmm: string) => new Date(`${ymd}T${hhmm}:00+05:30`);
const ids: Record<string, string> = {};

async function addAppt(key: string, calendarId: string, start: Date, minutes: number, contact: { first: string; email: string; phone?: string } | null, extra: Partial<typeof appointments.$inferInsert> = {}) {
  let contactId: string | null = null;
  if (contact) {
    const [c] = await t.admin.insert(contacts).values({ agencyId, subAccountId, firstName: contact.first, email: contact.email, phone: contact.phone ?? null }).returning({ id: contacts.id });
    contactId = c!.id;
  }
  const [a] = await t.admin
    .insert(appointments)
    .values({ agencyId, subAccountId, calendarId, contactId, startsAt: start, endsAt: new Date(start.getTime() + minutes * 60_000), ...extra })
    .returning({ id: appointments.id });
  ids[key] = a!.id;
}

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  asha = await t.createUser("asha@example.com");
  await t.admin.update(profiles).set({ fullName: "Asha Rao" }).where(eq(profiles.id, asha));
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: asha, role: "user", modules: ["calendars", "contacts"] });
  await t.admin.update(memberships).set({ dataScope: "assigned" }).where(and(eq(memberships.userId, asha), eq(memberships.subAccountId, subAccountId)));
  consult = await as(owner, (tx) => createCalendar(tx, { agencyId, subAccountId, userId: owner }, "Consultation"));
  demo = await as(owner, (tx) => createCalendar(tx, { agencyId, subAccountId, userId: owner }, "Demo"));

  const future = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);
  const past = new Date(Date.now() - 3 * 86_400_000).toISOString().slice(0, 10);
  await addAppt("meera", consult, ist(future, "10:00"), 30, { first: "Meera", email: "meera@example.com", phone: "+91 98100 00001" }, { meetingUrl: "https://meet.google.com/abc-defg-hij" });
  await addAppt("ravi", demo, ist(future, "11:00"), 60, { first: "Ravi", email: "ravi@example.com" }, { assignedUserId: asha });
  await addAppt("zara", consult, ist(future, "15:00"), 30, { first: "Zara", email: "zara@example.com" }, { status: "cancelled", meetingUrl: "javascript:alert(1)" });
  await addAppt("old", consult, ist(past, "09:00"), 30, { first: "Anil", email: "anil@example.com" }, { status: "no_show" });
  await addAppt("walkin", demo, ist(future, "17:00"), 30, null);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("appointment views: parsing and grid days", () => {
  it("reads filters from the address and ignores junk", () => {
    const g = parseCalendarViewParams({ view: "month", date: "2026-02-30", cal: `${consult},nope`, user: "x", status: "booked,bogus", color: "user" }, "Asia/Kolkata", new Date("2026-12-05T20:00:00Z"));
    expect(g).toMatchObject({ view: "month", date: "2026-12-06", calendarIds: [consult], user: "", statuses: ["booked"], color: "user" });
    expect(parseCalendarViewParams({}, "Asia/Kolkata").view).toBe("week");
    const l = parseListParams({ range: "custom", from: "2026-12-01", to: "bad", sort: "contact", page: "-3", user: "none", q: " meera " });
    expect(l).toMatchObject({ range: "custom", from: "2026-12-01", to: "", sort: "contact", dir: "asc", page: 1, user: "none", q: "meera" });
    expect(parseListParams({}).dir).toBe("asc"); // upcoming, soonest first
    expect(parseListParams({ range: "past" }).dir).toBe("desc");
  });

  it("works out the grid's days, steps and bounds in the account's time zone", () => {
    expect(gridDays("week", "2026-12-05")).toEqual(["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"]);
    const month = gridDays("month", "2026-12-17");
    expect(month).toHaveLength(42);
    expect(month[0]).toBe("2026-11-30");
    expect(gridDays("day", "2026-12-05")).toEqual(["2026-12-05"]);
    expect(shiftDate("month", "2026-01-31", 1)).toBe("2026-02-01");
    expect(shiftDate("week", "2026-12-05", -1)).toBe("2026-11-28");
    const b = gridBounds("day", "2026-12-05", "Asia/Kolkata");
    expect(b.from.toISOString()).toBe("2026-12-04T18:30:00.000Z");
    expect(b.to.toISOString()).toBe("2026-12-05T18:30:00.000Z");
    expect(minutesInZone(new Date("2026-12-05T04:30:00Z"), "Asia/Kolkata")).toBe(600);
    const c = listRangeBounds({ range: "custom", from: "2026-12-01", to: "2026-12-01" }, "Asia/Kolkata");
    expect(c.to!.getTime() - c.from!.getTime()).toBe(86_400_000);
  });
});

describe("appointment views: search", () => {
  it("lists every calendar's appointments with filters, search, sorting and paging", async () => {
    const all = await as(owner, (tx) => searchAppointments(tx, subAccountId, { sort: "start", dir: "asc" }));
    expect(all.total).toBe(5);
    expect(all.rows.map((r) => r.id)).toEqual([ids.old, ids.meera, ids.ravi, ids.zara, ids.walkin]);

    const upcoming = await as(owner, (tx) => searchAppointments(tx, subAccountId, { from: new Date() }));
    expect(upcoming.total).toBe(4);
    const past = await as(owner, (tx) => searchAppointments(tx, subAccountId, { to: new Date() }));
    expect(past.rows.map((r) => r.id)).toEqual([ids.old]);

    const demoOnly = await as(owner, (tx) => searchAppointments(tx, subAccountId, { calendarIds: [demo] }));
    expect(demoOnly.rows.map((r) => r.calendarName)).toEqual(["Demo", "Demo"]);
    expect((await as(owner, (tx) => searchAppointments(tx, subAccountId, { user: asha }))).rows.map((r) => r.id)).toEqual([ids.ravi]);
    expect((await as(owner, (tx) => searchAppointments(tx, subAccountId, { user: "none" }))).total).toBe(0); // the calendar's host has those with no person saved
    expect((await as(owner, (tx) => searchAppointments(tx, subAccountId, { statuses: ["cancelled", "no_show"] }))).total).toBe(2);

    expect((await as(owner, (tx) => searchAppointments(tx, subAccountId, { q: "MEERA" }))).rows.map((r) => r.id)).toEqual([ids.meera]);
    expect((await as(owner, (tx) => searchAppointments(tx, subAccountId, { q: "ravi@" }))).rows.map((r) => r.id)).toEqual([ids.ravi]);
    expect((await as(owner, (tx) => searchAppointments(tx, subAccountId, { q: "98100" }))).rows.map((r) => r.id)).toEqual([ids.meera]);
    expect((await as(owner, (tx) => searchAppointments(tx, subAccountId, { q: "%" }))).total).toBe(0);

    const byContact = await as(owner, (tx) => searchAppointments(tx, subAccountId, { sort: "contact", dir: "asc" }));
    expect(byContact.rows.map((r) => r.contactName)).toEqual(["Anil", "Meera", "Ravi", "Zara", null]);
    const byCalendarDesc = await as(owner, (tx) => searchAppointments(tx, subAccountId, { sort: "calendar", dir: "desc" }));
    expect(byCalendarDesc.rows[0]!.calendarName).toBe("Demo");

    const page2 = await as(owner, (tx) => searchAppointments(tx, subAccountId, { sort: "start", dir: "asc", limit: 2, offset: 2 }));
    expect(page2).toMatchObject({ total: 5 });
    expect(page2.rows.map((r) => r.id)).toEqual([ids.ravi, ids.zara]);

    const meera = all.rows.find((r) => r.id === ids.meera)!;
    expect(meera).toMatchObject({ meetingUrl: "https://meet.google.com/abc-defg-hij", contactPhone: "+91 98100 00001", calendarName: "Consultation" });
    expect(all.rows.find((r) => r.id === ids.zara)!.meetingUrl).toBeNull(); // only https links are shown
    expect(all.rows.find((r) => r.id === ids.ravi)!.assignedName).toBe("Asha Rao");
  });

  it("is with the calendar's host, unless a person is assigned; a round robin booking nobody has is with no one", async () => {
    const list = (user?: string) => as(owner, (tx) => searchAppointments(tx, subAccountId, { user }));
    const all = (await list()).rows;
    expect(all.find((r) => r.id === ids.meera)).toMatchObject({ assignedUserId: owner, assignedName: "owner" });
    expect((await list(asha)).rows.map((r) => r.id)).toEqual([ids.ravi]);
    expect((await list(owner)).total).toBe(all.length - 1);
    expect((await list("none")).total).toBe(0);

    const range = { from: new Date(Date.now() - 9 * 86_400_000), to: new Date(Date.now() + 9 * 86_400_000) };
    const listed = await as(owner, (tx) => listAppointments(tx, subAccountId, range));
    expect(listed.find((r) => r.id === ids.meera)).toMatchObject({ assignedUserId: owner, assignedName: "owner" });
    expect((await as(owner, (tx) => dashboardAppointments(tx, subAccountId))).next.map((a) => a.assignedName)).toEqual(["owner", "Asha Rao", "owner"]);

    const byUser = () => as(owner, (tx) => appointmentReport(tx, subAccountId, 30, { date: "booked", group: "user" })).then((r) => Object.fromEntries(r.rows.map((x) => [x.label, x.total])));
    expect(await byUser()).toEqual({ owner: 4, "Asha Rao": 1 });
    const custom = await as(owner, (tx) => runCustomReport(tx, subAccountId, { source: "appointments", measure: "count", groupBy: "assigned", range: "90d" }));
    expect(custom.rows.map((r) => r.label)).toContain("owner");
    expect(custom.rows.map((r) => r.label)).not.toContain("No owner");
    const team = await as(owner, (tx) => teamReport(tx, { agencyId, subAccountId }, 30));
    expect(team.rows.find((r) => r.userId === owner)).toMatchObject({ appointments: 1, noShow: 1 });

    await t.admin.update(calendars).set({ kind: "round_robin" }).where(eq(calendars.id, demo));
    expect((await list("none")).rows.map((r) => r.id)).toEqual([ids.walkin]);
    expect((await list(asha)).total).toBe(1);
    expect(await byUser()).toEqual({ owner: 3, "Asha Rao": 1, "(not assigned)": 1 });
    await t.admin.update(calendars).set({ kind: "single" }).where(eq(calendars.id, demo));
  });

  it("someone who sees only what's assigned to them gets only their appointments", async () => {
    const mine = await as(asha, (tx) => searchAppointments(tx, subAccountId, {}));
    expect(mine.rows.map((r) => r.id)).toEqual([ids.ravi]);
    expect(mine.total).toBe(1);
    expect((await as(asha, (tx) => searchAppointments(tx, subAccountId, { q: "meera" }))).total).toBe(0);
    await expect(as(asha, (tx) => rescheduleAppointment(tx, { subAccountId, userId: asha }, ids.meera!, new Date(Date.now() + 5 * 86_400_000)))).rejects.toThrow("Appointment not found.");
  });

  it("exports CSV rows in the account's time zone", async () => {
    const { rows } = await as(owner, (tx) => searchAppointments(tx, subAccountId, { calendarIds: [consult], statuses: ["booked"] }));
    const csv = appointmentsCsvRows(rows, "Asia/Kolkata");
    expect(csv[0]).toContain("Meeting link");
    expect(csv[1]).toMatchObject({ 1: "10:00", 2: "10:30", 3: "Asia/Kolkata", 4: "Meera", 7: "Consultation", 9: "Booked", 10: "https://meet.google.com/abc-defg-hij" });
  });
});

describe("appointment views: the team reschedules", () => {
  it("moves a booking keeping its length, clears sent reminders and adds a contact note", async () => {
    await t.admin.update(appointments).set({ remindersSent: ["confirmation", "r:1440"] }).where(eq(appointments.id, ids.ravi!));
    const day = new Date(Date.now() + 4 * 86_400_000).toISOString().slice(0, 10);
    const to = ist(day, "12:15");
    expect(await as(asha, (tx) => rescheduleAppointment(tx, { subAccountId, userId: asha }, ids.ravi!, to))).toEqual({ moved: true });
    const [row] = await t.admin.select().from(appointments).where(eq(appointments.id, ids.ravi!));
    expect(row!.startsAt.toISOString()).toBe(to.toISOString());
    expect(row!.endsAt.getTime() - row!.startsAt.getTime()).toBe(60 * 60_000);
    expect(row!.remindersSent).toEqual([]);
    expect(row!.rescheduledAt).not.toBeNull();
    // Asha can't see the contact's notes (only the booking is assigned to her), so no note; the move still happens.
    const notes = () => t.admin.select({ body: contactNotes.body, author: contactNotes.authorUserId }).from(contactNotes).where(eq(contactNotes.contactId, row!.contactId!)).orderBy(desc(contactNotes.createdAt));
    expect(await notes()).toEqual([]);
    const later = ist(day, "16:45");
    await as(owner, (tx) => rescheduleAppointment(tx, { subAccountId, userId: owner }, ids.ravi!, later));
    const [note] = await notes();
    expect(note!.body).toMatch(/^Moved "Demo" from .*12:15 pm to .*4:45 pm \(Asia\/Kolkata\)\.$/i);
    expect(note!.author).toBe(owner);
    expect(await as(owner, (tx) => rescheduleAppointment(tx, { subAccountId, userId: owner }, ids.ravi!, later))).toEqual({ moved: false });
  });

  it("refuses a clash on the same calendar, and cancelled bookings", async () => {
    const meera = (await t.admin.select().from(appointments).where(eq(appointments.id, ids.meera!)))[0]!;
    await addAppt("clash", consult, new Date(meera.startsAt.getTime() + 2 * 3_600_000), 30, null);
    await expect(as(owner, (tx) => rescheduleAppointment(tx, { subAccountId, userId: owner }, ids.clash!, new Date(meera.startsAt.getTime() + 10 * 60_000)))).rejects.toThrow("clashes with another booking");
    await expect(as(owner, (tx) => rescheduleAppointment(tx, { subAccountId, userId: owner }, ids.zara!, new Date(Date.now() + 9 * 86_400_000)))).rejects.toThrow("Only booked appointments");
    await expect(as(owner, (tx) => rescheduleAppointment(tx, { subAccountId, userId: owner }, ids.clash!, new Date("nope")))).rejects.toThrow("Pick a date and time.");
    // A cancelled booking no longer blocks its time.
    await as(owner, (tx) => setAppointmentStatus(tx, subAccountId, ids.meera!, "cancelled"));
    expect(await as(owner, (tx) => rescheduleAppointment(tx, { subAccountId, userId: owner }, ids.clash!, meera.startsAt))).toEqual({ moved: true });
  });
});
