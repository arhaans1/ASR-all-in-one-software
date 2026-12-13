import { appointments, calendars, contactNotes, contacts, memberships, subAccountMembers, withUser, workflowEnrollments, workflows, type UserTx } from "@asr/db";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { bookAppointmentForContact, createAgency, createCalendar, createSubAccount, repeatStarts, saveCalendarTeam, teamBookingCalendars } from "../src";

let t: TestDb;
let owner: string;
let asha: string;
let agencyId: string;
let subAccountId: string;
let consult: string;
let team: string;
let meera: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const ist = (ymd: string, hhmm: string) => new Date(`${ymd}T${hhmm}:00+05:30`);
const day = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  asha = await t.createUser("asha@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: asha, role: "user", modules: ["calendars", "contacts"] });
  await t.admin.update(memberships).set({ dataScope: "assigned" }).where(and(eq(memberships.userId, asha), eq(memberships.subAccountId, subAccountId)));
  consult = await as(owner, (tx) => createCalendar(tx, { agencyId, subAccountId, userId: owner }, "Consultation"));
  team = await as(owner, (tx) => createCalendar(tx, { agencyId, subAccountId, userId: owner }, "Sales call"));
  await as(owner, (tx) => saveCalendarTeam(tx, { agencyId, subAccountId }, team, { kind: "round_robin", members: [{ userId: owner }, { userId: asha }] }));
  const [c] = await t.admin.insert(contacts).values({ agencyId, subAccountId, firstName: "Meera", email: "meera@example.com" }).returning({ id: contacts.id });
  meera = c!.id;
});

afterAll(async () => {
  await t?.cleanup();
});

describe("the team books an appointment for a contact", () => {
  it("books outside the booking hours and on a paused calendar, with a contact note and the confirmation to come", async () => {
    await t.admin.update(calendars).set({ status: "paused" }).where(eq(calendars.id, consult));
    expect((await as(owner, (tx) => teamBookingCalendars(tx, subAccountId))).map((c) => c.name)).toEqual(["Consultation", "Sales call"]);
    // 21:00 IST: after the default opening hours.
    const start = ist(day, "21:00");
    const r = await as(owner, (tx) => bookAppointmentForContact(tx, { subAccountId, userId: owner }, { calendarId: consult, contactId: meera, startsAt: start, notes: "Asked for an evening slot." }));
    expect(r.calendarName).toBe("Consultation");
    const [row] = await t.admin.select().from(appointments).where(eq(appointments.id, r.appointmentId));
    expect(row).toMatchObject({ status: "booked", source: "team", contactId: meera, assignedUserId: null, notes: "Asked for an evening slot.", remindersSent: [] });
    expect(row!.endsAt.getTime() - row!.startsAt.getTime()).toBe(30 * 60_000);
    const notes = await t.admin.select({ body: contactNotes.body, author: contactNotes.authorUserId }).from(contactNotes).where(eq(contactNotes.contactId, meera));
    expect(notes).toHaveLength(1);
    expect(notes[0]!.author).toBe(owner);
    expect(notes[0]!.body).toMatch(/^Booked "Consultation" for .+ 9:00 pm \(Asia\/Kolkata\) by the team\.\n\nAsked for an evening slot\.$/i);
  });

  it("refuses a clashing time, and can skip the confirmation", async () => {
    await expect(as(owner, (tx) => bookAppointmentForContact(tx, { subAccountId, userId: owner }, { calendarId: consult, contactId: meera, startsAt: ist(day, "21:15") }))).rejects.toThrow(
      "That time clashes with another booking on this calendar.",
    );
    const r = await as(owner, (tx) => bookAppointmentForContact(tx, { subAccountId, userId: owner }, { calendarId: consult, contactId: meera, startsAt: ist(day, "21:30"), sendConfirmation: false }));
    const [row] = await t.admin.select({ sent: appointments.remindersSent }).from(appointments).where(eq(appointments.id, r.appointmentId));
    expect(row!.sent).toEqual(["confirmation"]);
  });

  it("on a round-robin calendar, needs a team member, and clashes are per member", async () => {
    const at = ist(day, "11:00");
    await expect(as(owner, (tx) => bookAppointmentForContact(tx, { subAccountId, userId: owner }, { calendarId: team, contactId: meera, startsAt: at }))).rejects.toThrow("Pick who it's with");
    const outsider = await t.createUser("outsider@example.com");
    await expect(as(owner, (tx) => bookAppointmentForContact(tx, { subAccountId, userId: owner }, { calendarId: team, contactId: meera, startsAt: at, hostUserId: outsider }))).rejects.toThrow(
      "That person isn't on this calendar's team.",
    );
    const a = await as(owner, (tx) => bookAppointmentForContact(tx, { subAccountId, userId: owner }, { calendarId: team, contactId: meera, startsAt: at, hostUserId: asha }));
    expect((await t.admin.select({ u: appointments.assignedUserId }).from(appointments).where(eq(appointments.id, a.appointmentId)))[0]!.u).toBe(asha);
    // The owner is free at the same time; Asha isn't.
    await as(owner, (tx) => bookAppointmentForContact(tx, { subAccountId, userId: owner }, { calendarId: team, contactId: meera, startsAt: at, hostUserId: owner }));
    await expect(as(owner, (tx) => bookAppointmentForContact(tx, { subAccountId, userId: owner }, { calendarId: team, contactId: meera, startsAt: at, hostUserId: asha }))).rejects.toThrow(
      "That time clashes with another of their bookings",
    );
  });

  it("only books contacts the person can see (row-level security)", async () => {
    // Asha sees only contacts assigned to her or with her bookings (Meera has one now); Ravi isn't.
    const [ravi] = await t.admin.insert(contacts).values({ agencyId, subAccountId, firstName: "Ravi", email: "ravi@example.com" }).returning({ id: contacts.id });
    await expect(as(asha, (tx) => bookAppointmentForContact(tx, { subAccountId, userId: asha }, { calendarId: consult, contactId: ravi!.id, startsAt: ist(day, "18:00") }))).rejects.toThrow("Contact not found.");
    await expect(as(owner, (tx) => bookAppointmentForContact(tx, { subAccountId, userId: owner }, { calendarId: consult, contactId: meera, startsAt: new Date(Date.now() - 3 * 86_400_000) }))).rejects.toThrow(
      "Pick a time from today on.",
    );
  });
});

describe("the team picks the length", () => {
  it("books any length on a one-per-time calendar, noted on the contact; a group calendar keeps its own", async () => {
    const [c] = await t.admin.insert(contacts).values({ agencyId, subAccountId, firstName: "Leela", email: "leela@example.com" }).returning({ id: contacts.id });
    const when = ist(day, "08:00");
    const r = await as(owner, (tx) => bookAppointmentForContact(tx, { subAccountId, userId: owner }, { calendarId: consult, contactId: c!.id, startsAt: when, durationMinutes: 75 }));
    const [row] = await t.admin.select().from(appointments).where(eq(appointments.id, r.appointmentId));
    expect(row!.endsAt.getTime() - row!.startsAt.getTime()).toBe(75 * 60_000);
    // 75 minutes from 8:00: 9:00 clashes, 9:15 is free.
    await expect(as(owner, (tx) => bookAppointmentForContact(tx, { subAccountId, userId: owner }, { calendarId: consult, contactId: c!.id, startsAt: ist(day, "09:00") }))).rejects.toThrow("clashes");
    await as(owner, (tx) => bookAppointmentForContact(tx, { subAccountId, userId: owner }, { calendarId: consult, contactId: c!.id, startsAt: ist(day, "09:15"), sendConfirmation: false }));
    const [note] = await t.admin.select({ body: contactNotes.body }).from(contactNotes).where(eq(contactNotes.contactId, c!.id)).orderBy(contactNotes.createdAt).limit(1);
    expect(note!.body).toMatch(/^Booked "Consultation" \(75 min\) for /);
    await expect(as(owner, (tx) => bookAppointmentForContact(tx, { subAccountId, userId: owner }, { calendarId: consult, contactId: c!.id, startsAt: ist(day, "12:00"), durationMinutes: 500 }))).rejects.toThrow("up to 480");

    const group = await as(owner, (tx) => createCalendar(tx, { agencyId, subAccountId, userId: owner }, "Group class"));
    await t.admin.update(calendars).set({ seatsPerSlot: 10 }).where(eq(calendars.id, group));
    expect((await as(owner, (tx) => teamBookingCalendars(tx, subAccountId))).find((x) => x.id === group)?.seatsPerSlot).toBe(10);
    await expect(as(owner, (tx) => bookAppointmentForContact(tx, { subAccountId, userId: owner }, { calendarId: group, contactId: c!.id, startsAt: ist(day, "12:00"), durationMinutes: 60 }))).rejects.toThrow(
      "Group bookings on this calendar are 30 minutes.",
    );
  });
});

describe("repeat bookings", () => {
  it("works out the same local time every week, 2 weeks, 4 weeks or month", () => {
    const start = ist("2027-01-31", "10:30");
    expect(repeatStarts(start, "Asia/Kolkata", "week", 3).map((d) => d.toISOString())).toEqual(["2027-01-31T05:00:00.000Z", "2027-02-07T05:00:00.000Z", "2027-02-14T05:00:00.000Z"]);
    expect(repeatStarts(start, "Asia/Kolkata", "2weeks", 2)[1]!.toISOString()).toBe("2027-02-14T05:00:00.000Z");
    expect(repeatStarts(start, "Asia/Kolkata", "4weeks", 2)[1]!.toISOString()).toBe("2027-02-28T05:00:00.000Z");
    // The 31st falls on the month's last day, then back to the 31st.
    expect(repeatStarts(start, "Asia/Kolkata", "month", 3).map((d) => d.toISOString())).toEqual(["2027-01-31T05:00:00.000Z", "2027-02-28T05:00:00.000Z", "2027-03-31T05:00:00.000Z"]);
    // Across a daylight saving change the local time stays the same.
    const ny = repeatStarts(new Date("2027-03-07T14:00:00Z"), "America/New_York", "week", 2);
    expect(ny[1]!.toISOString()).toBe("2027-03-14T13:00:00.000Z");
  });

  it("books the series with one confirmation, one note and one automation run", async () => {
    const [c] = await t.admin.insert(contacts).values({ agencyId, subAccountId, firstName: "Kiran", email: "kiran@example.com" }).returning({ id: contacts.id });
    const [wf] = await t.admin.insert(workflows).values({ agencyId, subAccountId, name: "Booked", status: "active", trigger: { type: "appointment_booked" } }).returning({ id: workflows.id });
    const base = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10);
    const r = await as(owner, (tx) =>
      bookAppointmentForContact(tx, { subAccountId, userId: owner }, { calendarId: consult, contactId: c!.id, startsAt: ist(base, "11:00"), repeat: { every: "week", times: 4 } }),
    );
    expect(r.appointmentIds).toHaveLength(4);
    expect(r.appointmentId).toBe(r.appointmentIds[0]);
    const rows = await t.admin.select().from(appointments).where(eq(appointments.contactId, c!.id)).orderBy(appointments.startsAt);
    expect(rows.map((a) => a.startsAt.getTime() - rows[0]!.startsAt.getTime())).toEqual([0, 7, 14, 21].map((d) => d * 86_400_000));
    expect(rows.map((a) => a.remindersSent)).toEqual([[], ["confirmation"], ["confirmation"], ["confirmation"]]);
    expect(rows.every((a) => a.source === "team" && a.status === "booked")).toBe(true);
    const notes = await t.admin.select().from(contactNotes).where(eq(contactNotes.contactId, c!.id));
    expect(notes).toHaveLength(1);
    expect(notes[0]!.body).toMatch(/^Booked "Consultation" 4 times \(every week\): /);
    const runs = await t.admin.select().from(workflowEnrollments).where(and(eq(workflowEnrollments.workflowId, wf!.id), eq(workflowEnrollments.contactId, c!.id)));
    expect(runs).toHaveLength(1);
  });

  it("books nothing when one of them clashes, and says which", async () => {
    const [c] = await t.admin.insert(contacts).values({ agencyId, subAccountId, firstName: "Lata" }).returning({ id: contacts.id });
    const base = new Date(Date.now() + 60 * 86_400_000).toISOString().slice(0, 10);
    // Something already at the third week's time.
    const third = repeatStarts(ist(base, "15:00"), "Asia/Kolkata", "week", 3)[2]!;
    await as(owner, (tx) => bookAppointmentForContact(tx, { subAccountId, userId: owner }, { calendarId: consult, contactId: meera, startsAt: third, sendConfirmation: false }));
    await expect(
      as(owner, (tx) => bookAppointmentForContact(tx, { subAccountId, userId: owner }, { calendarId: consult, contactId: c!.id, startsAt: ist(base, "15:00"), repeat: { every: "week", times: 3 } })),
    ).rejects.toThrow(/^Booking 3 of 3 \(.+\) clashes with another booking on this calendar\. Nothing was booked\.$/);
    expect(await t.admin.select().from(appointments).where(eq(appointments.contactId, c!.id))).toHaveLength(0);
    await expect(
      as(owner, (tx) => bookAppointmentForContact(tx, { subAccountId, userId: owner }, { calendarId: consult, contactId: c!.id, startsAt: ist(base, "15:00"), repeat: { every: "week", times: 13 } })),
    ).rejects.toThrow("Repeat it at most 12 times.");
  });
});
