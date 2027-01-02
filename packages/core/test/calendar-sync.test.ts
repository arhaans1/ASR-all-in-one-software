import { appointments, subAccountMembers, withAnon, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  authorizeUrl,
  availableSlots,
  bookAppointment,
  createAgency,
  createCalendar,
  createSubAccount,
  disconnectCalendar,
  exchangeCode,
  externalBusy,
  getCalendar,
  getCalendarConnection,
  getPublicCalendar,
  listAppointments,
  pushAppointment,
  saveCalendarConnection,
  setAppointmentStatus,
  signState,
  updateCalendar,
  verifyState,
  bookingMessages,
  getManagedAppointment,
  getMyCalendarConnection,
  hostCalendarStatus,
  manageToken,
  meetLinkOf,
  memberExternalBusy,
  parseNotifications,
  saveCalendarTeam,
  saveMyCalendarConnection,
  disconnectMyCalendar,
  runExternalMoves,
  appointmentStatus,
  deleteAppointment,
  bookingPageSlots,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
process.env.GOOGLE_OAUTH_CLIENT_ID = "gid";
process.env.GOOGLE_OAUTH_CLIENT_SECRET = "gsecret";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let calendarId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const visitor = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);

/** A fake Google: token refresh, free/busy and events. */
function fakeGoogle(busy: { start: string; end: string }[]) {
  const calls: { url: string; method: string; body: string }[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? "GET", body: String(init?.body ?? "") });
    if (url.includes("oauth2.googleapis.com/token")) return Response.json({ access_token: "fresh_access", expires_in: 3600, refresh_token: "refresh_1" });
    if (url.includes("userinfo")) return Response.json({ email: "dr.mehta@gmail.com" });
    if (url.includes("freeBusy")) return Response.json({ calendars: { primary: { busy } } });
    if (/\/events(\?|$)/.test(url) && init?.method === "POST") return Response.json({ id: "gevt_1" });
    if (url.includes("/events/gevt_1") && init?.method === "DELETE") return new Response(null, { status: 204 });
    if (url.includes("/events/gevt_1") && init?.method === "PATCH") return Response.json({ id: "gevt_1" });
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
  return { calls, f };
}

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
  calendarId = await as(owner, (tx) => createCalendar(tx, { agencyId, subAccountId, userId: owner }, "Consult"));
  const cal = (await as(owner, (tx) => getCalendar(tx, subAccountId, calendarId)))!;
  const allDay = { start: "00:00", end: "23:30" };
  await as(owner, (tx) => updateCalendar(tx, subAccountId, calendarId, { ...cal, minNoticeMinutes: 0, weeklyHours: { mon: [allDay], tue: [allDay], wed: [allDay], thu: [allDay], fri: [allDay], sat: [allDay], sun: [allDay] } }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("calendar sync", () => {
  it("signs OAuth state and builds the consent link", () => {
    const state = signState({ calendarId, subAccountId, userId: owner });
    expect(verifyState(state)).toMatchObject({ calendarId, userId: owner });
    expect(verifyState(state.replace(/.$/, (c) => (c === "A" ? "B" : "A")))).toBeNull();
    expect(verifyState(state, Date.now() + 11 * 60_000)).toBeNull();
    const url = new URL(authorizeUrl("google", "https://app.test/api/calendar-oauth/google/callback", state));
    expect(url.searchParams.get("access_type")).toBe("offline");
    expect(url.searchParams.get("scope")).toContain("calendar.events");
    expect(() => authorizeUrl("microsoft", "x", state, null)).toThrow("isn't switched on");
  });

  it("connects, blocks slots that are busy in Google, pushes bookings and removes cancelled ones", async () => {
    const cal = (await visitor((tx) => getPublicCalendar(tx, calendarId)))!;
    const slots = [...availableSlots(cal, []).values()].flat();
    const busySlot = slots[4]!;
    const freeSlot = slots[8]!;
    const g = fakeGoogle([{ start: busySlot.toISOString(), end: new Date(busySlot.getTime() + 30 * 60_000).toISOString() }]);

    const tokens = await exchangeCode("google", "code123", "https://app.test/cb", g.f);
    expect(tokens).toMatchObject({ refreshToken: "refresh_1", email: "dr.mehta@gmail.com" });
    await as(owner, (tx) => saveCalendarConnection(tx, { agencyId, subAccountId, calendarId, userId: owner }, "google", { ...tokens, expiresAt: new Date(0) }));
    expect(await as(owner, (tx) => getCalendarConnection(tx, subAccountId, calendarId))).toMatchObject({ provider: "google", accountEmail: "dr.mehta@gmail.com", lastError: null });

    const busy = await server((tx) => externalBusy(tx, calendarId, new Date(), new Date(Date.now() + 7 * 86_400_000), g.f));
    expect(busy).toHaveLength(1);
    expect(g.calls.some((c) => c.url.includes("oauth2.googleapis.com/token") && c.body.includes("grant_type=refresh_token"))).toBe(true); // expired token refreshed
    expect(availableSlots(cal, busy).get([...availableSlots(cal, busy).keys()][0]!)!.some((s) => s.getTime() === busySlot.getTime())).toBe(false);
    await expect(visitor((tx) => bookAppointment(tx, calendarId, { startsAt: busySlot.toISOString(), name: "A", email: "a@example.com", phone: "", notes: "" }, busy))).rejects.toThrow("isn't available");

    const { appointmentId } = await visitor((tx) => bookAppointment(tx, calendarId, { startsAt: freeSlot.toISOString(), name: "Meera Iyer", email: "meera@example.com", phone: "", notes: "First visit" }, busy));
    expect(await server((tx) => pushAppointment(tx, appointmentId, g.f))).toBe("created");
    const created = g.calls.find((c) => /\/events\?sendUpdates=all$/.test(c.url) && c.method === "POST")!;
    expect(JSON.parse(created.body)).toMatchObject({ summary: "Consult: Meera Iyer", start: { dateTime: freeSlot.toISOString() } });
    expect(await server((tx) => pushAppointment(tx, appointmentId, g.f))).toBe("unchanged"); // no duplicate event
    // Moved (the visitor rescheduled): the event's times are updated in place.
    expect(await server((tx) => pushAppointment(tx, appointmentId, g.f, { moved: true }))).toBe("moved");
    expect(JSON.parse(g.calls.find((c) => c.method === "PATCH" && c.url.includes("gevt_1"))!.body)).toMatchObject({ start: { dateTime: freeSlot.toISOString() } });
    const [appt] = await as(owner, (tx) => listAppointments(tx, subAccountId, { from: new Date(), to: new Date(Date.now() + 40 * 86_400_000) }));
    await as(owner, (tx) => setAppointmentStatus(tx, subAccountId, appt!.id, "cancelled"));
    expect(await server((tx) => pushAppointment(tx, appointmentId, g.f))).toBe("removed");
    expect(g.calls.some((c) => c.method === "DELETE" && c.url.includes("gevt_1"))).toBe(true);
  });

  it("deletes an appointment after removing its event, and reports a status change on one it can't find", async () => {
    const cal = (await visitor((tx) => getPublicCalendar(tx, calendarId)))!;
    const slot = bookingPageSlots(cal, [], [])[12]!;
    expect([...availableSlots(cal, []).values()].flat()[12]!.getTime()).toBe(slot.getTime()); // the booking page's slots
    const g = fakeGoogle([]);
    const { appointmentId } = await visitor((tx) => bookAppointment(tx, calendarId, { startsAt: slot.toISOString(), name: "Ravi K", email: "ravi@example.com", phone: "", notes: "" }));
    expect(await server((tx) => pushAppointment(tx, appointmentId, g.f))).toBe("created");
    // Still booked, but about to be deleted: the event goes as for a cancellation.
    expect(await server((tx) => pushAppointment(tx, appointmentId, g.f, { removing: true }))).toBe("removed");
    expect(g.calls.filter((c) => c.method === "DELETE" && c.url.includes("gevt_1"))).toHaveLength(1);
    expect(await as(owner, (tx) => appointmentStatus(tx, subAccountId, appointmentId))).toBe("booked");
    expect(await as(owner, (tx) => deleteAppointment(tx, subAccountId, appointmentId))).toBe(true);
    expect(await as(owner, (tx) => appointmentStatus(tx, subAccountId, appointmentId))).toBeNull();
    expect(await as(owner, (tx) => deleteAppointment(tx, subAccountId, appointmentId))).toBe(false);
    expect(await as(owner, (tx) => setAppointmentStatus(tx, subAccountId, appointmentId, "cancelled"))).toBe(false);
    // Someone outside the account sees nothing and deletes nothing (RLS).
    const stranger = await t.createUser("stranger@example.com");
    const { appointmentId: other } = await visitor((tx) => bookAppointment(tx, calendarId, { startsAt: bookingPageSlots(cal, [], [])[14]!.toISOString(), name: "Asha", email: "asha@example.com", phone: "", notes: "" }));
    expect(await as(stranger, (tx) => appointmentStatus(tx, subAccountId, other))).toBeNull();
    expect(await as(stranger, (tx) => deleteAppointment(tx, subAccountId, other))).toBe(false);
    expect(await as(owner, (tx) => appointmentStatus(tx, subAccountId, other))).toBe("booked");
  });

  it("titles the event with the calendar's event title", async () => {
    const cal = (await visitor((tx) => getPublicCalendar(tx, calendarId)))!;
    const g = fakeGoogle([]);
    const stored = (await as(owner, (tx) => getCalendar(tx, subAccountId, calendarId)))!;
    await as(owner, (tx) => updateCalendar(tx, subAccountId, calendarId, { ...stored, eventTitle: "  {{contact.first_name}}   <> Dr Mehta - {{contact.phone}} " }));
    expect((await as(owner, (tx) => getCalendar(tx, subAccountId, calendarId)))!.eventTitle).toBe("{{contact.first_name}} <> Dr Mehta - {{contact.phone}}");
    const { appointmentId } = await visitor((tx) => bookAppointment(tx, calendarId, { startsAt: bookingPageSlots(cal, [], [])[16]!.toISOString(), name: "Kiran Rao", email: "kiran@example.com", phone: "", notes: "" }));
    expect(await server((tx) => pushAppointment(tx, appointmentId, g.f))).toBe("created");
    expect(JSON.parse(g.calls.find((c) => /\/events\?sendUpdates=all$/.test(c.url) && c.method === "POST")!.body)).toMatchObject({ summary: "Kiran <> Dr Mehta" });
    expect(await as(owner, (tx) => deleteAppointment(tx, subAccountId, appointmentId))).toBe(true); // not left for the tests below
    // Too long is refused; empty goes back to the default.
    await expect(as(owner, (tx) => updateCalendar(tx, subAccountId, calendarId, { ...stored, eventTitle: "x".repeat(201) }))).rejects.toThrow("under 200 characters");
    await as(owner, (tx) => updateCalendar(tx, subAccountId, calendarId, { ...stored, eventTitle: "" }));
    expect((await as(owner, (tx) => getCalendar(tx, subAccountId, calendarId)))!.eventTitle).toBeNull();
    // The database refuses an empty title too.
    await expect(t.admin.execute(sql`update calendars set event_title = '' where id = ${calendarId}`)).rejects.toMatchObject({ cause: { constraint_name: "calendars_event_title_check" } });
  });

  it("records errors instead of breaking booking, and can be disconnected", async () => {
    const broken = (async () => new Response("nope", { status: 500 })) as unknown as typeof fetch;
    await t.admin.execute(`update calendar_connections set access_expires_at = now() - interval '1 hour'` as never);
    expect(await server((tx) => externalBusy(tx, calendarId, new Date(), new Date(Date.now() + 86_400_000), broken))).toEqual([]);
    expect((await as(owner, (tx) => getCalendarConnection(tx, subAccountId, calendarId)))!.lastError).toContain("Couldn't connect");
    await as(owner, (tx) => disconnectCalendar(tx, subAccountId, calendarId));
    expect(await as(owner, (tx) => getCalendarConnection(tx, subAccountId, calendarId))).toBeNull();
  });
});

describe("your own calendar and Google Meet links", () => {
  const MEET = "https://meet.google.com/abc-defg-hij";
  function fakeMeetGoogle(busy: { start: string; end: string }[]) {
    const calls: { url: string; method: string; body: string }[] = [];
    const f = (async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method ?? "GET", body: String(init?.body ?? "") });
      if (url.includes("oauth2.googleapis.com/token")) return Response.json({ access_token: "fresh", expires_in: 3600 });
      if (url.includes("freeBusy")) return Response.json({ calendars: { primary: { busy } } });
      if (url.includes("/events?sendUpdates=all&conferenceDataVersion=1") && init?.method === "POST") return Response.json({ id: "gevt_meet", hangoutLink: MEET });
      if (url.includes("/events/gevt_meet") && init?.method === "DELETE") return new Response(null, { status: 204 });
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;
    return { calls, f };
  }
  const tokens = (email: string) => ({ refreshToken: "r", accessToken: "a", expiresAt: new Date(0), email });

  it("reads the Meet link from an event", () => {
    expect(meetLinkOf({ hangoutLink: MEET })).toBe(MEET);
    expect(meetLinkOf({ conferenceData: { entryPoints: [{ entryPointType: "phone", uri: "tel:+1" }, { entryPointType: "video", uri: MEET }] } })).toBe(MEET);
    expect(meetLinkOf({ hangoutLink: "javascript:alert(1)" })).toBeNull();
  });

  it("each person connects their own calendar; only they can see it", async () => {
    await as(owner, (tx) => saveMyCalendarConnection(tx, owner, "google", tokens("owner@gmail.com")));
    expect(await as(owner, (tx) => getMyCalendarConnection(tx, owner))).toMatchObject({ provider: "google", accountEmail: "owner@gmail.com" });
    const other = await t.createUser("other@example.com");
    expect(await as(other, (tx) => getMyCalendarConnection(tx, owner))).toBeNull();
    await expect(as(other, (tx) => saveMyCalendarConnection(tx, owner, "google", tokens("x@gmail.com")))).rejects.toThrow();
    expect(await server((tx) => hostCalendarStatus(tx, calendarId))).toEqual([{ userId: owner, provider: "google", connection: "google_direct" }]);
  });

  it("the host's own calendar blocks slots and gets the booking, with a Meet link in the event, page and messages", async () => {
    const cal = (await as(owner, (tx) => getCalendar(tx, subAccountId, calendarId)))!;
    await as(owner, (tx) => updateCalendar(tx, subAccountId, calendarId, { ...cal, meetingLink: "google_meet" }));
    const pub = (await visitor((tx) => getPublicCalendar(tx, calendarId)))!;
    const slots = [...availableSlots(pub, []).values()].flat();
    const busySlot = slots[20]!;
    const g = fakeMeetGoogle([{ start: busySlot.toISOString(), end: new Date(busySlot.getTime() + 30 * 60_000).toISOString() }]);
    // No booking-calendar connection any more: the owner's own Google calendar counts.
    const busy = await server((tx) => externalBusy(tx, calendarId, new Date(), new Date(Date.now() + 7 * 86_400_000), g.f));
    expect(busy).toHaveLength(1);

    const { appointmentId } = await visitor((tx) => bookAppointment(tx, calendarId, { startsAt: slots[24]!.toISOString(), name: "Neha Joshi", email: "neha@example.com", phone: "", notes: "" }, busy));
    expect(await server((tx) => pushAppointment(tx, appointmentId, g.f))).toBe("created");
    const create = g.calls.find((c) => c.method === "POST" && c.url.includes("/events"))!;
    expect(create.url).toContain("conferenceDataVersion=1");
    expect(JSON.parse(create.body)).toMatchObject({ conferenceData: { createRequest: { requestId: appointmentId, conferenceSolutionKey: { type: "hangoutsMeet" } } } });
    const [row] = await t.admin.select().from(appointments).where(eq(appointments.id, appointmentId));
    expect(row).toMatchObject({ meetingUrl: MEET, externalEventId: "gevt_meet", externalOwnerUserId: owner });
    expect((await server((tx) => getManagedAppointment(tx, manageToken(appointmentId))))!.meetingUrl).toBe(MEET);

    const [msg] = bookingMessages({
      kind: "confirmation", email: "neha@example.com", phone: null, first_name: "Neha", unsubscribed: false, calendar_name: "Consult",
      starts_at: row!.startsAt, timezone: "Asia/Kolkata", location: null, business_name: "Clinic", appointment_id: appointmentId, origin: null,
      meeting_url: MEET, host_name: "Dr Owner",
      notifications: parseNotifications({ email: true, confirmBody: "{{location}}\nWith {{host_name}} · {{meeting_link}}" }),
    });
    expect(msg!.body).toBe(`Join online: ${MEET}\nWith Dr Owner · ${MEET}`);

    // Cancelled: the event is removed from the host's calendar and the link cleared.
    await as(owner, (tx) => setAppointmentStatus(tx, subAccountId, appointmentId, "cancelled"));
    expect(await server((tx) => pushAppointment(tx, appointmentId, g.f))).toBe("removed");
    expect(g.calls.some((c) => c.method === "DELETE" && c.url.includes("gevt_meet"))).toBe(true);
    const [after] = await t.admin.select().from(appointments).where(eq(appointments.id, appointmentId));
    expect(after).toMatchObject({ meetingUrl: null, externalEventId: null });
  });

  it("round robin: each member's own calendar blocks only them; hosts must be on the team", async () => {
    const asha = await t.createUser("asha.rr@example.com");
    await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: asha, role: "user", modules: ["calendars"] });
    await as(asha, (tx) => saveMyCalendarConnection(tx, asha, "google", tokens("asha@gmail.com")));
    await as(owner, (tx) => saveCalendarTeam(tx, { agencyId, subAccountId }, calendarId, { kind: "round_robin", members: [{ userId: asha }, { userId: owner }] }));
    const at = new Date(Date.now() + 3 * 86_400_000);
    const g = fakeMeetGoogle([{ start: at.toISOString(), end: new Date(at.getTime() + 3_600_000).toISOString() }]);
    const byMember = await server((tx) => memberExternalBusy(tx, calendarId, new Date(), new Date(Date.now() + 7 * 86_400_000), g.f));
    expect([...byMember.values()].map((b) => b.length)).toEqual([1, 1]); // both connected Google
    // Only the calendar's own connection blocks everyone on a team calendar (none here).
    expect(await server((tx) => externalBusy(tx, calendarId, new Date(), new Date(Date.now() + 7 * 86_400_000), g.f))).toEqual([]);

    const stranger = await t.createUser("stranger.rr@example.com");
    await expect(as(owner, (tx) => saveCalendarTeam(tx, { agencyId, subAccountId }, calendarId, { kind: "single", ownerUserId: stranger, members: [] }))).rejects.toThrow("host must be");
    await as(owner, (tx) => saveCalendarTeam(tx, { agencyId, subAccountId }, calendarId, { kind: "single", ownerUserId: asha, members: [] }));
    expect((await as(owner, (tx) => getCalendar(tx, subAccountId, calendarId)))!.ownerUserId).toBe(asha);
    await as(asha, (tx) => disconnectMyCalendar(tx, asha));
    expect(await as(asha, (tx) => getMyCalendarConnection(tx, asha))).toBeNull();
  });
});

describe("two-way moves", () => {
  /** A Google whose event "gevt_mv" currently sits at `at` (or was deleted). */
  function movableGoogle(at: () => { start: string; end: string } | "deleted") {
    const calls: { url: string; method: string }[] = [];
    const f = (async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method ?? "GET" });
      if (url.includes("oauth2.googleapis.com/token")) return Response.json({ access_token: "fresh", expires_in: 3600 });
      if (url.includes("freeBusy")) return Response.json({ calendars: { primary: { busy: [] } } });
      if (/\/events(\?|$)/.test(url) && init?.method === "POST") return Response.json({ id: "gevt_mv" });
      if (url.includes("/events/gevt_mv") && (init?.method ?? "GET") === "GET") {
        const t = at();
        return t === "deleted" ? new Response("gone", { status: 410 }) : Response.json({ id: "gevt_mv", status: "confirmed", start: { dateTime: t.start }, end: { dateTime: t.end } });
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;
    return { calls, f };
  }
  const iso = (d: Date) => d.toISOString();
  const plus = (d: Date, mins: number) => new Date(d.getTime() + mins * 60_000);

  it("a move in the host's Google Calendar moves the booking, notes it on the contact and restarts reminders; conflicts and deletions leave it", async () => {
    const tokens = { refreshToken: "refresh_mv", accessToken: "a", expiresAt: new Date(0), email: "dr.mehta@gmail.com" };
    await as(owner, (tx) => saveCalendarConnection(tx, { agencyId, subAccountId, calendarId, userId: owner }, "google", tokens));
    const cal = (await visitor((tx) => getPublicCalendar(tx, calendarId)))!;
    const slots = [...availableSlots(cal, []).values()].flat();
    const original = slots[20]!;
    const target = slots[40]!;
    let eventAt: { start: string; end: string } | "deleted" = { start: iso(original), end: iso(plus(original, 30)) };
    const g = movableGoogle(() => eventAt);
    const { appointmentId } = await visitor((tx) => bookAppointment(tx, calendarId, { startsAt: iso(original), name: "Ravi Kumar", email: "ravi@example.com", phone: "", notes: "" }, []));
    expect(await server((tx) => pushAppointment(tx, appointmentId, g.f))).toBe("created");
    await t.admin.update(appointments).set({ remindersSent: ["confirmation"] }).where(eq(appointments.id, appointmentId));

    // Unchanged over there: nothing happens.
    expect(await server((tx) => runExternalMoves((fn) => withService(t.admin, fn), { fetch: g.f }))).toMatchObject({ checked: 1, moved: 0 });
    // Checked at most every 10 minutes.
    expect(await runExternalMoves((fn) => withService(t.admin, fn), { fetch: g.f })).toMatchObject({ checked: 0 });

    // The host drags it to a new time (and makes it 45 minutes).
    eventAt = { start: iso(target), end: iso(plus(target, 45)) };
    await t.admin.execute(sql`update appointments set external_checked_at = null`);
    expect(await runExternalMoves((fn) => withService(t.admin, fn), { fetch: g.f })).toMatchObject({ checked: 1, moved: 1 });
    const [moved] = await t.admin.select().from(appointments).where(eq(appointments.id, appointmentId));
    expect(moved!.startsAt.getTime()).toBe(target.getTime());
    expect(moved!.endsAt.getTime()).toBe(plus(target, 45).getTime());
    expect(moved!.remindersSent).toEqual([]); // the visitor gets a fresh confirmation with the new time
    expect(moved!.rescheduledAt).not.toBeNull();
    const [note] = await t.admin.execute<{ body: string }>(sql`select body from contact_notes where contact_id = ${moved!.contactId} order by created_at desc limit 1`);
    expect(note!.body).toMatch(/^Moved "Consult" from .* in the host's Google Calendar\.$/);
    // The check timestamp alone doesn't fill the audit log.
    const audits = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from audit_log where entity_id = ${appointmentId} and action = 'update' and metadata -> 'changed' = '["external_checked_at"]'::jsonb`);
    expect(audits[0]!.n).toBe(0);

    // Moved onto another booking: the booking stays and the contact gets a note.
    const other = slots[60]!;
    await visitor((tx) => bookAppointment(tx, calendarId, { startsAt: iso(other), name: "Anita", email: "anita@example.com", phone: "", notes: "" }, []));
    eventAt = { start: iso(other), end: iso(plus(other, 30)) };
    await t.admin.execute(sql`update appointments set external_checked_at = null`);
    expect(await runExternalMoves((fn) => withService(t.admin, fn), { fetch: g.f })).toMatchObject({ moved: 0, conflicts: 1 });
    const [stayed] = await t.admin.select().from(appointments).where(eq(appointments.id, appointmentId));
    expect(stayed!.startsAt.getTime()).toBe(target.getTime());
    const [warn] = await t.admin.execute<{ body: string }>(sql`select body from contact_notes where contact_id = ${moved!.contactId} order by created_at desc limit 1`);
    expect(warn!.body).toContain("overlaps another booking, so the booking stayed");

    // Deleted over there, or moved into the past: left alone.
    eventAt = "deleted";
    await t.admin.execute(sql`update appointments set external_checked_at = null`);
    expect(await runExternalMoves((fn) => withService(t.admin, fn), { fetch: g.f })).toMatchObject({ moved: 0, conflicts: 0 });
    eventAt = { start: iso(plus(new Date(), -120)), end: iso(plus(new Date(), -90)) };
    await t.admin.execute(sql`update appointments set external_checked_at = null`);
    expect(await runExternalMoves((fn) => withService(t.admin, fn), { fetch: g.f })).toMatchObject({ moved: 0 });
    expect((await t.admin.select().from(appointments).where(eq(appointments.id, appointmentId)))[0]!.startsAt.getTime()).toBe(target.getTime());

    // People can't call the runner's functions.
    await expect(as(owner, (tx) => tx.execute(sql`select app.apply_external_move(${appointmentId}::uuid, now() + interval '1 day', now() + interval '25 hours', 'google')`))).rejects.toThrow();
  });
});
