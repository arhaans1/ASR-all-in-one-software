import { contactNotes, withAnon, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addDays,
  availableSlots,
  bookAppointment,
  bookingQuestionsSchema,
  checkBookingAnswers,
  createAgency,
  createCalendar,
  createSubAccount,
  getBusyTimes,
  getCalendar,
  getPublicCalendar,
  listAppointments,
  listContacts,
  setAppointmentStatus,
  setCalendarBookingQuestions,
  setCalendarDateHours,
  updateCalendar,
  ymdInZone,
  zonedTimeToUtc,
} from "../src";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let calendarId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const visitor = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);
const allWeek = { start: "00:00", end: "23:30" };

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  calendarId = await as(owner, (tx) => createCalendar(tx, { agencyId, subAccountId, userId: owner }, "Consultation"));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("calendars", () => {
  it("validates settings", async () => {
    const cal = (await as(owner, (tx) => getCalendar(tx, subAccountId, calendarId)))!;
    const base = { ...cal, weeklyHours: { mon: [{ start: "10:00", end: "09:00" }] } };
    await expect(as(owner, (tx) => updateCalendar(tx, subAccountId, calendarId, base))).rejects.toThrow("ends before it starts");
    await expect(as(owner, (tx) => updateCalendar(tx, subAccountId, calendarId, { ...cal, timezone: "Mars/Base" }))).rejects.toThrow("time zone");
    await as(owner, (tx) =>
      updateCalendar(tx, subAccountId, calendarId, {
        ...cal,
        minNoticeMinutes: 0,
        bufferMinutes: 0,
        tags: ["booked-call"],
        weeklyHours: { mon: [allWeek], tue: [allWeek], wed: [allWeek], thu: [allWeek], fri: [allWeek], sat: [allWeek], sun: [allWeek] },
      }),
    );
  });

  it("a visitor books an open slot; it then disappears and can't be double-booked", async () => {
    const cal = (await visitor((tx) => getPublicCalendar(tx, calendarId)))!;
    const slots = [...availableSlots(cal, []).values()].flat();
    const slot = slots[3]!;
    await visitor((tx) => bookAppointment(tx, calendarId, { startsAt: slot.toISOString(), name: "Meera Iyer", email: "Meera@Example.com", phone: "", notes: "Sensitive teeth" }));
    await expect(visitor((tx) => bookAppointment(tx, calendarId, { startsAt: slot.toISOString(), name: "Other", email: "o@example.com", phone: "", notes: "" }))).rejects.toThrow("isn't available");
    await expect(visitor((tx) => bookAppointment(tx, calendarId, { startsAt: new Date(slot.getTime() + 60_000).toISOString(), name: "Odd", email: "x@example.com", phone: "", notes: "" }))).rejects.toThrow("isn't available");

    const busy = await visitor((tx) => getBusyTimes(tx, calendarId, new Date(), new Date(Date.now() + 40 * 86_400_000)));
    expect(availableSlots(cal, busy).get([...availableSlots(cal, busy).keys()][0]!)!.some((s) => s.getTime() === slot.getTime())).toBe(false);

    const list = await as(owner, (tx) => listAppointments(tx, subAccountId, { from: new Date(), to: new Date(Date.now() + 40 * 86_400_000) }));
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ contactName: "Meera Iyer", contactEmail: "meera@example.com", status: "booked", source: "booking page", calendarName: "Consultation" });
    const { rows } = await as(owner, (tx) => listContacts(tx, subAccountId, { q: "meera" }));
    expect(rows[0]!.tags).toEqual(["booked-call"]);

    // Cancelling frees the slot again.
    await as(owner, (tx) => setAppointmentStatus(tx, subAccountId, list[0]!.id, "cancelled"));
    await visitor((tx) => bookAppointment(tx, calendarId, { startsAt: slot.toISOString(), name: "Other Person", email: "o@example.com", phone: "+91 98000 00000", notes: "" }));
    // ...and restoring the cancelled one now clashes.
    await expect(as(owner, (tx) => setAppointmentStatus(tx, subAccountId, list[0]!.id, "booked"))).rejects.toThrow("taken");
  });

  it("a booking saves the phone in one format and doesn't replace an existing contact's tidy number", async () => {
    const { createContact, bookingInput, checkoutInput, registrationInput, chatStartInput } = await import("../src");
    const asha = await as(owner, (tx) => createContact(tx, { agencyId, subAccountId, userId: owner }, { firstName: "Asha", phone: "+919845055555" }));
    const cal = (await visitor((tx) => getPublicCalendar(tx, calendarId)))!;
    const slot = [...availableSlots(cal, await visitor((tx) => getBusyTimes(tx, calendarId, new Date(), new Date(Date.now() + 40 * 86_400_000)))).values()].flat()[7]!;
    await visitor((tx) => bookAppointment(tx, calendarId, { startsAt: slot.toISOString(), name: "Asha Rao", email: "asha@example.com", phone: "98450 55555", notes: "" }));
    const [row] = await t.admin.$client`select id, phone, email from contacts where sub_account_id = ${subAccountId} and phone like '%9845055555'`;
    expect(row).toMatchObject({ id: asha.id, phone: "+919845055555", email: "asha@example.com" });
    // The same for the other public pages that take a phone.
    expect(bookingInput.parse({ startsAt: slot.toISOString(), name: "A", email: "a@example.com", phone: "098450-55555", notes: "" }).phone).toBe("+919845055555");
    expect(checkoutInput.parse({ name: "A", email: "a@example.com", phone: "098450 55555" }).phone).toBe("+919845055555");
    expect(registrationInput.parse({ name: "A", email: "a@example.com", phone: "98450 55555", sessionAt: slot.toISOString() }).phone).toBe("+919845055555");
    expect(chatStartInput.parse({ name: "A", phone: "98450 55555", message: "Hi" }).phone).toBe("+919845055555");
    // Not a valid number: kept as typed (as before), empty stays empty.
    expect(checkoutInput.parse({ name: "A", email: "a@example.com", phone: "1234567" }).phone).toBe("1234567");
    expect(checkoutInput.parse({ name: "A", email: "a@example.com", phone: "" }).phone).toBe("");
  });

  it("date-specific hours: set, shown to visitors, enforced when booking, and removed", async () => {
    const today = ymdInZone(new Date(), "Asia/Kolkata");
    const evening = addDays(today, 2);
    const closed = addDays(today, 3);
    await as(owner, (tx) => setCalendarDateHours(tx, subAccountId, calendarId, evening, [{ start: "18:00", end: "19:00" }]));
    await as(owner, (tx) => setCalendarDateHours(tx, subAccountId, calendarId, closed, []));
    await expect(as(owner, (tx) => setCalendarDateHours(tx, subAccountId, calendarId, evening, [{ start: "19:00", end: "18:00" }]))).rejects.toThrow("ends before it starts");
    await expect(as(owner, (tx) => setCalendarDateHours(tx, subAccountId, calendarId, "2099-02-30", []))).rejects.toThrow("Not a real date");

    let cal = (await visitor((tx) => getPublicCalendar(tx, calendarId)))!;
    expect(cal.dateHours).toEqual({ [evening]: [{ start: "18:00", end: "19:00" }], [closed]: [] });
    const slots = availableSlots(cal, []);
    expect(slots.get(evening)![0]!.toISOString()).toBe(zonedTimeToUtc(evening, "18:00", "Asia/Kolkata").toISOString());
    expect(slots.get(evening)!.every((s) => s >= zonedTimeToUtc(evening, "18:00", "Asia/Kolkata") && s < zonedTimeToUtc(evening, "19:00", "Asia/Kolkata"))).toBe(true);
    expect(slots.get(closed)).toBeUndefined();

    const at = (ymd: string, hhmm: string) => zonedTimeToUtc(ymd, hhmm, "Asia/Kolkata").toISOString();
    await expect(visitor((tx) => bookAppointment(tx, calendarId, { startsAt: at(evening, "10:00"), name: "Early", email: "early@example.com", phone: "", notes: "" }))).rejects.toThrow("isn't available");
    await expect(visitor((tx) => bookAppointment(tx, calendarId, { startsAt: at(closed, "10:00"), name: "Closed", email: "closed@example.com", phone: "", notes: "" }))).rejects.toThrow("isn't available");
    await visitor((tx) => bookAppointment(tx, calendarId, { startsAt: at(evening, "18:00"), name: "Evening", email: "evening@example.com", phone: "", notes: "" }));

    // Past dates are dropped on save.
    await as(owner, (tx) => setCalendarDateHours(tx, subAccountId, calendarId, "2020-01-01", []));
    expect(Object.keys((await as(owner, (tx) => getCalendar(tx, subAccountId, calendarId)))!.dateHours)).toEqual([evening, closed]);

    // A full save keeps them; removing one date brings back the weekly hours.
    const saved = (await as(owner, (tx) => getCalendar(tx, subAccountId, calendarId)))!;
    await as(owner, (tx) => updateCalendar(tx, subAccountId, calendarId, { ...saved, dateHours: undefined }));
    await as(owner, (tx) => setCalendarDateHours(tx, subAccountId, calendarId, closed, null));
    cal = (await visitor((tx) => getPublicCalendar(tx, calendarId)))!;
    expect(Object.keys(cal.dateHours ?? {})).toEqual([evening]);
    expect(availableSlots(cal, []).get(closed)?.length).toBeGreaterThan(0);
  });

  it("booking questions: validated, shown to visitors, answered, kept on the appointment and in the contact note", async () => {
    expect(() => bookingQuestionsSchema.parse([{ id: "a", label: "Pick", kind: "choice", options: ["Only one"] }])).toThrow("at least two choices");
    expect(() => bookingQuestionsSchema.parse([{ id: "a", label: "One" , kind: "text" }, { id: "a", label: "Two", kind: "text" }])).toThrow("same id");
    expect(() => bookingQuestionsSchema.parse([{ id: "Bad Id", label: "One", kind: "text" }])).toThrow();
    expect(bookingQuestionsSchema.parse([{ id: "a", label: " Short ", kind: "text", options: ["x"] }])).toEqual([{ id: "a", label: "Short", kind: "text", required: false, options: [] }]);

    const qs = [
      { id: "service", label: "Which service?", kind: "choice" as const, required: true, options: ["Braces", "Whitening"] },
      { id: "history", label: "Anything about your teeth we should know?", kind: "long" as const, required: false, options: [] },
    ];
    expect(() => checkBookingAnswers(qs, {})).toThrow("Please answer: Which service?");
    expect(() => checkBookingAnswers(qs, { service: "Implants" })).toThrow("Pick one of the choices");
    expect(checkBookingAnswers(qs, { service: "Braces", history: "  ", other: "ignored" })).toEqual([{ id: "service", label: "Which service?", value: "Braces" }]);

    const saved = (await as(owner, (tx) => getCalendar(tx, subAccountId, calendarId)))!;
    await as(owner, (tx) => updateCalendar(tx, subAccountId, calendarId, { ...saved, bookingQuestions: qs }));
    const cal = (await visitor((tx) => getPublicCalendar(tx, calendarId)))!;
    expect(cal.bookingQuestions).toEqual(qs);

    const slot = [...availableSlots(cal, []).values()].flat()[10]!;
    await expect(visitor((tx) => bookAppointment(tx, calendarId, { startsAt: slot.toISOString(), name: "No Answer", email: "na@example.com", phone: "", notes: "" }))).rejects.toThrow("Please answer");
    const { appointmentId } = await visitor((tx) =>
      bookAppointment(tx, calendarId, { startsAt: slot.toISOString(), name: "Asked Person", email: "asked@example.com", phone: "", notes: "Mornings please", answers: { service: "Whitening", history: "Sensitive gums" } }),
    );
    const list = await as(owner, (tx) => listAppointments(tx, subAccountId, { from: new Date(), to: new Date(Date.now() + 40 * 86_400_000) }));
    const appt = list.find((a) => a.id === appointmentId)!;
    expect(appt.answers).toEqual([
      { id: "service", label: "Which service?", value: "Whitening" },
      { id: "history", label: "Anything about your teeth we should know?", value: "Sensitive gums" },
    ]);
    const notes = await t.admin.select({ body: contactNotes.body }).from(contactNotes).where(eq(contactNotes.contactId, appt.contactId!));
    expect(notes.map((n) => n.body).join("\n")).toContain("Which service?: Whitening\nAnything about your teeth we should know?: Sensitive gums\n\nMornings please");

    // The database refuses oversized answers even if called directly.
    await expect(
      visitor((tx) => tx.execute(sql`select app.book_appointment(${calendarId}, ${new Date(slot.getTime() + 3_600_000).toISOString()}::timestamptz, ${JSON.stringify({ email: "big@example.com", answers: Array.from({ length: 11 }, (_, i) => ({ id: String(i), label: "Q", value: "A" })) })}::jsonb, '')`)),
    ).rejects.toThrow();

    await as(owner, (tx) => setCalendarBookingQuestions(tx, subAccountId, calendarId, []));
    expect((await visitor((tx) => getPublicCalendar(tx, calendarId)))!.bookingQuestions).toEqual([]);
  });
});
