import { appointments, withAnon, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  availableSlots,
  bookAppointment,
  bookingMessages,
  cancelManagedAppointment,
  connectEmailChannel,
  connectWhatsAppChannel,
  createAgency,
  createCalendar,
  createSubAccount,
  fillBooking,
  getBusyTimes,
  getCalendar,
  getManagedAppointment,
  getPublicCalendar,
  listContacts,
  manageToken,
  parseNotifications,
  rescheduleManagedAppointment,
  runAppointmentReminders,
  appointmentAfter,
  isAccountPage,
  paidBookingNextUrl,
  setAppointmentAfterUrl,
  setAppointmentOrigin,
  updateCalendar,
  updateCalendarNotifications,
  verifyManageToken,
  type MailMessage,
  type TransportFactory,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let calendarId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const visitor = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const mails: MailMessage[] = [];
let sentCount = 0;
const transport: TransportFactory = () => ({ verify: async () => {}, sendMail: async (m) => (mails.push(m), { messageId: `<${++sentCount}@t>` }) });
const waBodies: Record<string, unknown>[] = [];
const fetchFake = (async (url: string, init?: RequestInit) => {
  if (url.includes("fields=display_phone_number")) return Response.json({ display_phone_number: "+91 90000 11111" });
  waBodies.push(JSON.parse(String(init?.body)));
  return Response.json({ messages: [{ id: `wamid.${++sentCount}` }] });
}) as unknown as typeof fetch;
const deps = { transport, fetch: fetchFake };
const allWeek = { start: "00:00", end: "23:45" };

async function book(at: Date, name: string, email: string, phone = "") {
  const { appointmentId } = await visitor((tx) => bookAppointment(tx, calendarId, { startsAt: at.toISOString(), name, email, phone, notes: "" }));
  await server((tx) => setAppointmentOrigin(tx, appointmentId, "https://book.test"));
  return appointmentId;
}
async function slots() {
  const cal = (await visitor((tx) => getPublicCalendar(tx, calendarId)))!;
  const busy = await visitor((tx) => getBusyTimes(tx, calendarId, new Date(), new Date(Date.now() + 40 * 86_400_000)));
  return { cal, busy, list: [...availableSlots(cal, busy).values()].flat() };
}

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  const scope = { agencyId, subAccountId, userId: owner };
  await as(owner, (tx) => connectEmailChannel(tx, scope, { address: "hi@smile.in", displayName: "Smile Dental", host: "smtp.test", port: 465, user: "u", password: "p" }, transport));
  await as(owner, (tx) => connectWhatsAppChannel(tx, scope, { phoneNumberId: "1234567890", accessToken: "EAAG".padEnd(40, "x"), appSecret: "secret_secret_123" }, fetchFake));
  calendarId = await as(owner, (tx) => createCalendar(tx, scope, "Consultation"));
  const cal = (await as(owner, (tx) => getCalendar(tx, subAccountId, calendarId)))!;
  await as(owner, (tx) =>
    updateCalendar(tx, subAccountId, calendarId, {
      ...cal,
      minNoticeMinutes: 0,
      bufferMinutes: 0,
      slotIntervalMinutes: 15,
      location: "MG Road clinic",
      weeklyHours: { mon: [allWeek], tue: [allWeek], wed: [allWeek], thu: [allWeek], fri: [allWeek], sat: [allWeek], sun: [allWeek] },
    }),
  );
});

afterAll(async () => {
  await t?.cleanup();
});

describe("booking message settings", () => {
  it("fill in defaults, keep reminders unique and newest-first, and fill merge fields", () => {
    const n = parseNotifications({});
    expect(n).toMatchObject({ email: false, whatsapp: "off", confirmation: true, reminders: [1440, 60], allowCancel: true, allowReschedule: true, manageCutoffHours: 2 });
    expect(parseNotifications({ reminders: [60, 1440, 60] }).reminders).toEqual([1440, 60]);
    expect(parseNotifications({ reminders: "junk" }).email).toBe(false); // bad data falls back to defaults
    const text = fillBooking("Hi {{first_name}},\n\n{{calendar}} at {{date_time}}.\n{{location}}\n\n\n{{manage_link}}\n{{contact.first_name}} {{unknown}}", {
      first_name: "Meera",
      calendar: "Consultation",
      date_time: "Mon",
      location: "",
      manage_link: "",
      business: "Smile",
    });
    expect(text).toBe("Hi Meera,\n\nConsultation at Mon.\n\nMeera {{unknown}}");
  });

  it("turns a due item into email, WhatsApp (QR) text or an API template", () => {
    const base = {
      kind: "confirmation",
      email: "m@example.com",
      phone: "+91 98765 43210",
      first_name: "Meera",
      unsubscribed: false,
      calendar_name: "Consultation",
      starts_at: "2026-12-07T05:00:00Z",
      timezone: "Asia/Kolkata",
      location: null,
      business_name: "Smile Dental",
      appointment_id: "11111111-1111-4111-8111-111111111111",
      origin: "https://book.test",
    };
    const email = bookingMessages({ ...base, notifications: parseNotifications({ email: true }) });
    expect(email).toHaveLength(1);
    expect(email[0]).toMatchObject({ channel: "email", to: "m@example.com", subject: "Booked: Consultation on Mon, 7 Dec 2026, 10:30 am (Asia/Kolkata)" });
    expect(email[0]!.body).toContain(`https://book.test/book/manage/${manageToken(base.appointment_id)}`);
    // Unsubscribed from email: no email. No link when the visitor can neither cancel nor move.
    expect(bookingMessages({ ...base, unsubscribed: true, notifications: parseNotifications({ email: true }) })).toEqual([]);
    expect(bookingMessages({ ...base, notifications: parseNotifications({ email: true, allowCancel: false, allowReschedule: false }) })[0]!.body).not.toContain("book/manage");
    const qr = bookingMessages({ ...base, kind: "r:60", notifications: parseNotifications({ whatsapp: "qr" }) });
    expect(qr).toMatchObject([{ channel: "whatsapp_qr", to: "+91 98765 43210", subject: null }]);
    expect(qr[0]!.body).toContain("A reminder of your Consultation");
    const api = bookingMessages({ ...base, notifications: parseNotifications({ whatsapp: "api", confirmTemplate: { name: "booking_confirmed", language: "en", params: ["{{first_name}}", "{{date_time}}"] } }) });
    expect(api[0]).toMatchObject({ channel: "whatsapp", template: { name: "booking_confirmed", params: ["Meera", "Mon, 7 Dec 2026, 10:30 am (Asia/Kolkata)"] } });
    // No reminder template: no API reminder (Meta needs a template outside the 24-hour window).
    expect(bookingMessages({ ...base, kind: "r:60", notifications: parseNotifications({ whatsapp: "api", confirmTemplate: { name: "booking_confirmed", language: "en" } }) })).toEqual([]);
  });

  it("are checked when saved", async () => {
    await expect(as(owner, (tx) => updateCalendarNotifications(tx, subAccountId, calendarId, { whatsapp: "api" }))).rejects.toThrow("approved WhatsApp template");
    await expect(as(owner, (tx) => updateCalendarNotifications(tx, subAccountId, calendarId, { email: true, reminders: [5] }))).rejects.toThrow("15 minutes");
    const stranger = await t.createUser("stranger@example.com");
    await expect(as(stranger, (tx) => updateCalendarNotifications(tx, subAccountId, calendarId, { email: true }))).rejects.toThrow("can't change this calendar");
  });
});

describe("booking confirmations and reminders", () => {
  it("send nothing until the calendar turns them on", async () => {
    const { list } = await slots();
    await book(list.find((x) => x.getTime() > Date.now() + 2 * 86_400_000)!, "Quiet Person", "quiet@example.com");
    expect(await runAppointmentReminders(server, deps)).toEqual({ due: 0, sent: 0 });
    // Turning them on later doesn't confirm bookings older than a day.
    await t.admin.execute(sql`update appointments set created_at = now() - interval '2 days'`);
  });

  it("confirm by email and WhatsApp template, once, and remind before the start", async () => {
    await as(owner, (tx) =>
      updateCalendarNotifications(tx, subAccountId, calendarId, {
        email: true,
        whatsapp: "api",
        confirmTemplate: { name: "booking_confirmed", language: "en", params: ["{{first_name}}", "{{manage_link}}"] },
        reminders: [1440, 60],
      }),
    );
    const { list } = await slots();
    const later = list.find((s) => s.getTime() > Date.now() + 3 * 86_400_000)!;
    const id = await book(later, "Meera Iyer", "meera@example.com", "+91 98765 43210");
    mails.length = 0;
    waBodies.length = 0;
    expect(await runAppointmentReminders(server, deps)).toEqual({ due: 1, sent: 2 });
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ to: "meera@example.com", subject: expect.stringMatching(/^Booked: Consultation on /) });
    expect(String(mails[0]!.text)).toContain("MG Road clinic");
    expect(String(mails[0]!.text)).toContain(`https://book.test/book/manage/${manageToken(id)}`);
    expect(waBodies[0]).toMatchObject({ type: "template", to: "919876543210", template: { name: "booking_confirmed", components: [{ parameters: [{ text: "Meera" }, { text: `https://book.test/book/manage/${manageToken(id)}` }] }] } });
    expect(await runAppointmentReminders(server, deps)).toEqual({ due: 0, sent: 0 }); // not twice

    // Booked days ago for 50 minutes from now: the 1-hour reminder is due (by email; no reminder template).
    const soon = new Date(Date.now() + 50 * 60_000);
    await t.admin.update(appointments).set({ startsAt: soon, endsAt: new Date(soon.getTime() + 30 * 60_000), createdAt: new Date(Date.now() - 3 * 86_400_000) }).where(eq(appointments.id, id));
    mails.length = 0;
    expect(await runAppointmentReminders(server, deps)).toEqual({ due: 1, sent: 1 });
    expect(mails[0]).toMatchObject({ subject: expect.stringMatching(/^Reminder: Consultation on /) });
    expect(await runAppointmentReminders(server, deps)).toEqual({ due: 0, sent: 0 });
    const [row] = await t.admin.select({ sent: appointments.remindersSent }).from(appointments).where(eq(appointments.id, id));
    expect(row!.sent).toEqual(["confirmation", "r:60"]); // the 24-hour reminder's window has passed
  });
});

describe("the visitor's manage link", () => {
  it("is signed", () => {
    const id = "22222222-2222-4222-8222-222222222222";
    const token = manageToken(id);
    expect(verifyManageToken(token)).toBe(id);
    expect(verifyManageToken(token.slice(0, -1) + (token.endsWith("x") ? "y" : "x"))).toBeNull();
    expect(verifyManageToken(`33333333-3333-4333-8333-333333333333.${token.split(".")[1]}`)).toBeNull();
    expect(verifyManageToken("nonsense")).toBeNull();
  });

  it("lets the visitor move the booking to an open time (reminders start over) and cancel it", async () => {
    const { list } = await slots();
    // A slot whose next hour is open too (late in the day, "an hour later" can fall after closing).
    const open = new Set(list.map((s) => s.getTime()));
    const at = list.find((s) => s.getTime() > Date.now() + 5 * 86_400_000 && open.has(s.getTime() + 3_600_000) && open.has(s.getTime() + 15 * 60_000))!;
    const id = await book(at, "Arjun Rao", "arjun@example.com");
    const token = manageToken(id);
    await runAppointmentReminders(server, deps);
    const appt = (await server((tx) => getManagedAppointment(tx, token)))!;
    expect(appt).toMatchObject({ status: "booked", calendarName: "Consultation", firstName: "Arjun", canCancel: true, canReschedule: true, locked: null });
    expect(await server((tx) => getManagedAppointment(tx, token.slice(0, -1) + (token.endsWith("x") ? "y" : "x")))).toBeNull();

    // Another visitor holds the slot an hour later: that one can't be taken.
    const taken = new Date(at.getTime() + 3_600_000);
    await book(taken, "Other", "other@example.com");
    await runAppointmentReminders(server, deps);
    const s = await slots();
    await expect(server((tx) => rescheduleManagedAppointment(tx, token, taken.toISOString(), s.cal, s.busy, appt))).rejects.toThrow("isn't available");
    // 15 minutes later overlaps its own old time, which is fine.
    const next = new Date(at.getTime() + 15 * 60_000);
    await server((tx) => rescheduleManagedAppointment(tx, token, next.toISOString(), s.cal, s.busy, appt));
    const [moved] = await t.admin.select().from(appointments).where(eq(appointments.id, id));
    expect(moved).toMatchObject({ startsAt: next, status: "booked", remindersSent: [] });
    expect(moved!.rescheduledAt).not.toBeNull();
    mails.length = 0;
    // Sent for this booking alone right after the move (the visitor's request), and claimed once: a tick at the same
    // moment doesn't send it again.
    const [now1, tick1] = await Promise.all([runAppointmentReminders(server, deps, id), runAppointmentReminders(server, deps)]);
    expect(now1.sent + tick1.sent).toBe(1);
    expect(mails.map((m) => m.to)).toEqual(["arjun@example.com"]); // a notice with the new time
    expect(mails[0]).toMatchObject({ subject: expect.stringMatching(/^Rescheduled: Consultation on /) });
    expect(String(mails[0]!.text)).toContain("Your booking has moved.");
    expect(String(mails[0]!.text)).toContain(`https://book.test/book/manage/${token}`);

    await server((tx) => cancelManagedAppointment(tx, token, "  Something came up at work.  "));
    // The visitor is told by email that it's cancelled (once; no manage link, no reason repeated back).
    mails.length = 0;
    expect(await runAppointmentReminders(server, deps, id)).toEqual({ due: 1, sent: 1 });
    expect(mails[0]).toMatchObject({ to: "arjun@example.com", subject: expect.stringMatching(/^Cancelled: Consultation on /) });
    expect(String(mails[0]!.text)).toContain("has been cancelled");
    expect(String(mails[0]!.text)).not.toContain("/book/manage/");
    expect(String(mails[0]!.text)).not.toContain("Something came up");
    expect(await runAppointmentReminders(server, deps)).toEqual({ due: 0, sent: 0 });
    expect((await server((tx) => getManagedAppointment(tx, token)))!).toMatchObject({ status: "cancelled", canCancel: false, canReschedule: false });
    expect((await t.admin.select({ r: appointments.cancelReason }).from(appointments).where(eq(appointments.id, id)))[0]!.r).toBe("Something came up at work.");
    await expect(server((tx) => cancelManagedAppointment(tx, token))).rejects.toThrow("already been cancelled");
    // A booking cancelled before its confirmation went out (an unpaid hold given back, say) gets no "cancelled" email.
    const hold = await book(new Date(at.getTime() + 2 * 86_400_000), "Held Hari", "hari@example.com");
    await t.admin.update(appointments).set({ status: "cancelled" }).where(eq(appointments.id, hold));
    expect(await runAppointmentReminders(server, deps, hold)).toEqual({ due: 0, sent: 0 });
    const [contact] = (await as(owner, (tx) => listContacts(tx, subAccountId, { q: "arjun" }))).rows;
    const notes = await t.admin.execute<{ body: string }>(sql`select body from contact_notes where contact_id = ${contact!.id} order by created_at`);
    expect(notes.map((n) => n.body)).toEqual([expect.stringMatching(/^Booked/), expect.stringMatching(/^Moved "Consultation" from .* using their booking link\.$/), expect.stringMatching(/^Cancelled "Consultation"[^]*using their booking link\.\nReason: Something came up at work\.$/)]);
  });

  it("follows the calendar's rules: no cancelling or moving when turned off or too close to the start", async () => {
    const { list } = await slots();
    // An hour from now, inside the 2-hour cutoff, whatever the time of day: late at night the open slots near now can
    // all be taken by the tests above, so this one goes in directly, on a second calendar (same default cutoff).
    const soonAt = new Date(Math.ceil((Date.now() + 60 * 60_000) / 60_000) * 60_000);
    const evening = await as(owner, (tx) => createCalendar(tx, { agencyId, subAccountId, userId: owner }, "Evening"));
    const [late] = await t.admin
      .insert(appointments)
      .values({ agencyId, subAccountId, calendarId: evening, startsAt: soonAt, endsAt: new Date(soonAt.getTime() + 30 * 60_000), source: "booking page" })
      .returning({ id: appointments.id });
    const soonToken = manageToken(late!.id);
    expect((await server((tx) => getManagedAppointment(tx, soonToken)))!).toMatchObject({ canCancel: false, canReschedule: false, locked: expect.stringContaining("2 hours") });
    await expect(server((tx) => cancelManagedAppointment(tx, soonToken))).rejects.toThrow("too close");

    await as(owner, (tx) => updateCalendarNotifications(tx, subAccountId, calendarId, { email: true, allowCancel: false, allowReschedule: true }));
    const far = list.find((s) => s.getTime() > Date.now() + 10 * 86_400_000)!;
    const token = manageToken(await book(far, "Firm Fiona", "fiona@example.com"));
    expect((await server((tx) => getManagedAppointment(tx, token)))!).toMatchObject({ canCancel: false, canReschedule: true });
    await expect(server((tx) => cancelManagedAppointment(tx, token))).rejects.toThrow("can't be changed online");
  });
});

describe("the booking page's host and a paid funnel booking's next step", () => {
  it("shows the host set on the calendar (https photos only)", async () => {
    const cal = await as(owner, (tx) => createCalendar(tx, { agencyId, subAccountId, userId: owner }, "Host test"));
    const c = (await as(owner, (tx) => getCalendar(tx, subAccountId, cal)))!;
    const base = { ...c, dateHours: undefined, bookingQuestions: undefined };
    await expect(as(owner, (tx) => updateCalendar(tx, subAccountId, cal, { ...base, hostName: "Dr. Priya", hostPhotoUrl: "http://x.test/p.jpg" }))).rejects.toThrow("https://");
    await as(owner, (tx) => updateCalendar(tx, subAccountId, cal, { ...base, hostName: "  Dr. Priya ", hostPhotoUrl: "https://x.test/p.jpg" }));
    expect(await visitor((tx) => getPublicCalendar(tx, cal))).toMatchObject({ hostName: "Dr. Priya", hostPhotoUrl: "https://x.test/p.jpg" });
    await as(owner, (tx) => updateCalendar(tx, subAccountId, cal, { ...base, hostName: "", hostPhotoUrl: "" }));
    expect(await visitor((tx) => getPublicCalendar(tx, cal))).toMatchObject({ hostName: null, hostPhotoUrl: null });
  });

  it("keeps the next step only on the site the visitor booked on, once", async () => {
    const at = new Date(Date.now() + 20 * 86_400_000);
    const [a] = await t.admin
      .insert(appointments)
      .values({ agencyId, subAccountId, calendarId, startsAt: at, endsAt: new Date(at.getTime() + 30 * 60_000), source: "booking page" })
      .returning({ id: appointments.id });
    const id = a!.id;
    // No origin yet: nothing kept.
    await server((tx) => setAppointmentAfterUrl(tx, id, "https://book.test/thank-you"));
    expect(await server((tx) => appointmentAfter(tx, id))).toBeNull();
    await server((tx) => setAppointmentOrigin(tx, id, "https://book.test"));
    await server((tx) => setAppointmentAfterUrl(tx, id, "https://evil.test/thank-you"));
    await server((tx) => setAppointmentAfterUrl(tx, id, "https://book.test.evil.test/x"));
    expect(await server((tx) => appointmentAfter(tx, id))).toBeNull();
    await server((tx) => setAppointmentAfterUrl(tx, id, "https://book.test/thank-you?a=1"));
    await server((tx) => setAppointmentAfterUrl(tx, id, "https://book.test/other"));
    expect(await server((tx) => appointmentAfter(tx, id))).toEqual({ url: "https://book.test/thank-you?a=1", start: at, end: new Date(at.getTime() + 30 * 60_000), name: "Consultation" });
    // Visitors and staff can't call either.
    await expect(visitor((tx) => appointmentAfter(tx, id))).rejects.toThrow();
    await expect(as(owner, (tx) => setAppointmentAfterUrl(tx, id, "https://book.test/x"))).rejects.toThrow();
  });

  it("also keeps a next step on one of the account's own site domains (booked on the app's address), never another's", async () => {
    const other = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Other Co" }));
    await t.admin.execute(sql`insert into domains (agency_id, sub_account_id, hostname, status) values
      (${agencyId}, ${subAccountId}, 'lp.smile.test', 'active'), (${agencyId}, ${subAccountId}, 'pending.smile.test', 'pending'),
      (${agencyId}, ${other}, 'lp.other.test', 'active')`);
    let day = 21;
    const fresh = async () => {
      const at = new Date(Date.now() + day++ * 86_400_000);
      const [a] = await t.admin
        .insert(appointments)
        .values({ agencyId, subAccountId, calendarId, startsAt: at, endsAt: new Date(at.getTime() + 30 * 60_000), source: "booking page" })
        .returning({ id: appointments.id });
      await server((tx) => setAppointmentOrigin(tx, a!.id, "https://crm.example.test"));
      return a!.id;
    };
    // What /api/book keeps (paidBookingNextUrl), and what the database then keeps.
    const keep = (next: unknown) => server((tx) => paidBookingNextUrl(tx, next, "https://crm.example.test", subAccountId));
    expect(await keep(`https://crm.example.test/p/${subAccountId}/thanks`)).toBe(`https://crm.example.test/p/${subAccountId}/thanks`);
    expect(await keep("https://lp.smile.test/thanks?a=1")).toBe("https://lp.smile.test/thanks?a=1");
    for (const bad of ["https://lp.other.test/thanks", "https://unknown.test/thanks", "http://lp.smile.test/thanks", "https://lp.smile.test:8443/x", "https://x@lp.smile.test/x", "https://lp.smile.test/a b", "/thanks", 42, null])
      expect(await keep(bad)).toBeNull();
    // The server's own check of "one of the account's pages" knows its domains too (the contact link after paying).
    expect(await server((tx) => isAccountPage(tx, "https://lp.smile.test/thanks", subAccountId))).toBe(true);
    expect(await server((tx) => isAccountPage(tx, "https://lp.other.test/thanks", subAccountId))).toBe(false);

    const id = await fresh();
    await server((tx) => setAppointmentAfterUrl(tx, id, "https://lp.other.test/thanks"));
    await server((tx) => setAppointmentAfterUrl(tx, id, "https://pending.smile.test/thanks"));
    await server((tx) => setAppointmentAfterUrl(tx, id, "https://lp.smile.test.evil.test/thanks"));
    await server((tx) => setAppointmentAfterUrl(tx, id, "http://lp.smile.test/thanks"));
    expect(await server((tx) => appointmentAfter(tx, id))).toBeNull();
    await server((tx) => setAppointmentAfterUrl(tx, id, "https://lp.smile.test/thanks"));
    expect((await server((tx) => appointmentAfter(tx, id)))?.url).toBe("https://lp.smile.test/thanks");
    const onApp = await fresh();
    await server((tx) => setAppointmentAfterUrl(tx, onApp, `https://crm.example.test/p/${subAccountId}/thanks`));
    expect((await server((tx) => appointmentAfter(tx, onApp)))?.url).toBe(`https://crm.example.test/p/${subAccountId}/thanks`);
  });
});
