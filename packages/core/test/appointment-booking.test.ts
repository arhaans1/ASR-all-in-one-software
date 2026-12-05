import { appointments, calendars, contactNotes, contacts, memberships, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { bookAppointmentForContact, createAgency, createCalendar, createSubAccount, saveCalendarTeam, teamBookingCalendars } from "../src";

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
