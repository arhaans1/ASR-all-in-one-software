import { appointments, contacts, messages, subAccountMembers, withAnon, withService, withUser, workflowEnrollments, type UserTx } from "@asr/db";
import { eq, inArray, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  bookAppointment,
  bookAppointmentForContact,
  cancelManagedAppointment,
  connectEmailChannel,
  createAgency,
  createContact,
  createCalendar,
  createSubAccount,
  createWorkflow,
  externalBusy,
  getCalendar,
  manageToken,
  memberExternalBusy,
  mergeContacts,
  pushAppointment,
  reassignAppointment,
  rescheduleAppointment,
  runAppointmentReminders,
  runDueWorkflows,
  runExternalMoves,
  saveCalendarConnection,
  saveCalendarTeam,
  saveMyCalendarConnection,
  saveWorkflow,
  setAppointmentOrigin,
  setAppointmentStatus,
  setWorkflowStatus,
  updateCalendar,
  updateCalendarNotifications,
  type MailMessage,
  type TransportFactory,
  type WeeklyHours,
  type WorkflowStep,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
process.env.GOOGLE_OAUTH_CLIENT_ID = "gid";
process.env.GOOGLE_OAUTH_CLIENT_SECRET = "gsecret";
process.env.MICROSOFT_OAUTH_CLIENT_ID = "mid";
process.env.MICROSOFT_OAUTH_CLIENT_SECRET = "msecret";

let t: TestDb;
let owner: string;
let asha: string; // Google
let ravi: string; // Outlook
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const visitor = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const allDay = { start: "00:00", end: "23:45" };
const everyDay: WeeklyHours = { mon: [allDay], tue: [allDay], wed: [allDay], thu: [allDay], fri: [allDay], sat: [allDay], sun: [allDay] };
const day = (offset: number, hhmm: string) => new Date(`${new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10)}T${hhmm}:00+05:30`);
const row = async (id: string) => (await t.admin.select().from(appointments).where(eq(appointments.id, id)))[0]!;
const scope = () => ({ agencyId, subAccountId, userId: owner });

type Event = { id: string; account: string; provider: "google" | "microsoft"; title: string; text: string; location: string; start: string; end: string; free: boolean; guests: string[]; live: boolean };
type Notice = { to: string; what: "invite" | "update" | "cancel"; event: string };

/** Google and Outlook calendars that remember their events, and what their guests were emailed. The access token is the account. */
function fakeCalendars(opts: { refuse?: string } = {}) {
  const events: Event[] = [];
  const notices: Notice[] = [];
  const posts: { account: string; url: string; body: Record<string, unknown> }[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const account = String((init?.headers as Record<string, string> | undefined)?.Authorization ?? "").replace("Bearer ", "");
    const google = url.includes("googleapis.com/calendar");
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, any>) : {};
    const iso = (d: { dateTime: string } | undefined) => (d ? new Date(d.dateTime.endsWith("Z") ? d.dateTime : `${d.dateTime}Z`).toISOString() : "");
    // Google tells the guests only when asked; Outlook always does.
    const tell = (e: Event, what: Notice["what"]) => {
      if (!google || url.includes("sendUpdates=all")) notices.push(...e.guests.map((to) => ({ to, what, event: e.id })));
    };
    if (url.includes("freeBusy")) {
      const busy = events.filter((e) => e.live && !e.free && (e.account === account || e.guests.includes(account))).map((e) => ({ start: e.start, end: e.end }));
      return Response.json({ calendars: { primary: { busy } } });
    }
    if (url.includes("calendarView")) {
      const value = events.filter((e) => e.live && (e.account === account || e.guests.includes(account))).map((e) => ({ start: { dateTime: e.start }, end: { dateTime: e.end }, showAs: e.free ? "free" : "busy" }));
      return Response.json({ value });
    }
    if (method === "POST" && /\/events(\?|$)/.test(url)) {
      posts.push({ account, url, body });
      const guests = ((body.attendees ?? []) as Record<string, any>[]).map((a) => String(a.email ?? a.emailAddress?.address));
      if (opts.refuse && guests.includes(opts.refuse)) return new Response(JSON.stringify({ error: "Invalid attendee email." }), { status: 400 });
      const e: Event = {
        id: `ev_${events.length + 1}`, account, provider: google ? "google" : "microsoft", live: true, guests,
        title: String(body.summary ?? body.subject), text: String(body.description ?? body.body?.content ?? ""), location: String(body.location?.displayName ?? body.location ?? ""),
        start: iso(body.start), end: iso(body.end), free: body.transparency === "transparent" || body.showAs === "free",
      };
      events.push(e);
      tell(e, "invite");
      return Response.json({ id: e.id, ...(body.conferenceData ? { hangoutLink: `https://meet.google.com/${e.id.replace("_", "-")}` } : {}) });
    }
    const e = events.find((x) => url.includes(`/events/${x.id}`) && (url.split(`/events/${x.id}`)[1] === "" || url.split(`/events/${x.id}`)[1]!.startsWith("?")) && x.account === account);
    if (!e || !e.live) return new Response("gone", { status: 404 });
    if (method === "GET") return Response.json({ id: e.id, start: { dateTime: e.start }, end: { dateTime: e.end } });
    if (method === "DELETE") {
      e.live = false;
      tell(e, "cancel");
      return new Response(null, { status: 204 });
    }
    if (method === "PATCH") {
      // The guest list may only change when it's sent: a move must never send it (it would drop people's answers).
      expect(body).not.toHaveProperty("attendees");
      Object.assign(e, { start: iso(body.start) || e.start, end: iso(body.end) || e.end, text: String(body.description ?? body.body?.content ?? e.text) });
      tell(e, "update");
      return Response.json({ id: e.id });
    }
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
  return { f, events, notices, posts, live: () => events.filter((e) => e.live), told: (to: string) => notices.filter((n) => n.to === to).map((n) => `${n.what} ${n.event}`) };
}

const connectOwn = (userId: string, provider: "google" | "microsoft", email: string) =>
  as(userId, (tx) => saveMyCalendarConnection(tx, userId, provider, { refreshToken: "r", accessToken: email, expiresAt: new Date(Date.now() + 86_400_000), email }));

async function makeCalendar(name: string, more: Record<string, unknown> = {}) {
  const id = await as(owner, (tx) => createCalendar(tx, scope(), name));
  const cal = (await as(owner, (tx) => getCalendar(tx, subAccountId, id)))!;
  await as(owner, (tx) => updateCalendar(tx, subAccountId, id, { ...cal, minNoticeMinutes: 0, bufferMinutes: 0, slotIntervalMinutes: 15, weeklyHours: everyDay, ...more } as Parameters<typeof updateCalendar>[3]));
  return id;
}
const team = (id: string, ...userIds: string[]) => as(owner, (tx) => saveCalendarTeam(tx, { agencyId, subAccountId }, id, { kind: "round_robin", members: userIds.map((userId) => ({ userId })) }));
const book = async (cal: string, at: Date, who: { name: string; email?: string; phone?: string; notes?: string }) =>
  (await visitor((tx) => bookAppointment(tx, cal, { startsAt: at.toISOString(), name: who.name, email: who.email ?? "", phone: who.phone ?? "", notes: who.notes ?? "" }))).appointmentId;
const push = (id: string, f: typeof fetch, opts?: Parameters<typeof pushAppointment>[3]) => server((tx) => pushAppointment(tx, id, f, opts));

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  asha = await t.createUser("asha@example.com");
  ravi = await t.createUser("ravi@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await t.admin.insert(subAccountMembers).values([asha, ravi].map((userId) => ({ subAccountId, agencyId, userId, role: "user" as const, modules: ["calendars"] })));
  await t.admin.execute(sql`update public.profiles set full_name = case when id = ${asha}::uuid then 'Asha Nair' else 'Ravi Kumar' end where id in (${asha}::uuid, ${ravi}::uuid)`);
  await connectOwn(asha, "google", "asha@gmail.com");
  await connectOwn(ravi, "microsoft", "ravi@outlook.com");
});

afterAll(async () => {
  await t?.cleanup();
});

describe("the calendar settings", () => {
  it("invites the booker by default, and keeps a tidy list of extra invitees", async () => {
    const id = await makeCalendar("Settings");
    const save = async (patch: Record<string, unknown>) => {
      const cal = (await as(owner, (tx) => getCalendar(tx, subAccountId, id)))!;
      // The app's form doesn't send what it doesn't know: left out means unchanged.
      const rest: Record<string, unknown> = { ...cal };
      delete rest.inviteBooker;
      delete rest.extraInvitees;
      await as(owner, (tx) => updateCalendar(tx, subAccountId, id, { ...rest, ...patch } as Parameters<typeof updateCalendar>[3]));
      const c = (await as(owner, (tx) => getCalendar(tx, subAccountId, id)))!;
      return { on: c.inviteBooker, extra: c.extraInvitees };
    };
    expect(await save({})).toEqual({ on: true, extra: [] });
    expect(await save({ extraInvitees: " Boss@Example.com, ops@example.com;boss@example.com " })).toEqual({ on: true, extra: ["boss@example.com", "ops@example.com"] });
    expect(await save({ inviteBooker: false })).toEqual({ on: false, extra: ["boss@example.com", "ops@example.com"] });
    expect(await save({ inviteBooker: true, extraInvitees: [] })).toEqual({ on: true, extra: [] });
    await expect(save({ extraInvitees: "not-an-email" })).rejects.toThrow("isn't an email address");
    await expect(save({ extraInvitees: Array.from({ length: 21 }, (_, i) => `p${i}@example.com`) })).rejects.toThrow("Up to 20");
  });
});

describe("one contact, two calls with two team members", () => {
  let first: string;
  let second: string;
  let firstCal: string;
  let secondCal: string;
  const g = fakeCalendars();
  const neha = { name: "Neha Joshi", email: "neha@example.com" };

  it("gives each call its own invite, from its own host's calendar", async () => {
    firstCal = await makeCalendar("Strategy call", { meetingLink: "google_meet" });
    secondCal = await makeCalendar("Onboarding call", { location: "https://zoom.example/ravi" });
    await team(firstCal, asha);
    await team(secondCal, ravi);
    first = await book(firstCal, day(3, "10:00"), neha);
    second = await book(secondCal, day(2, "16:00"), neha);
    expect((await row(first)).contactId).toBe((await row(second)).contactId);
    expect(await push(first, g.f)).toBe("created");
    expect(await push(second, g.f)).toBe("created");

    expect(g.live()).toMatchObject([
      { id: "ev_1", account: "asha@gmail.com", provider: "google", guests: ["neha@example.com"], start: day(3, "10:00").toISOString(), free: false },
      { id: "ev_2", account: "ravi@outlook.com", provider: "microsoft", guests: ["neha@example.com"], start: day(2, "16:00").toISOString(), location: "https://zoom.example/ravi", free: false },
    ]);
    expect(g.live()[0]!.text).toContain("With: Asha Nair");
    expect(g.live()[1]!.text).toContain("With: Ravi Kumar");
    // Google is told to email the guest, who can neither see nor add others; the Meet link is this booking's own.
    expect(g.posts[0]!.url).toContain("sendUpdates=all");
    expect(g.posts[0]!.body).toMatchObject({ attendees: [{ email: "neha@example.com", displayName: "Neha Joshi" }], guestsCanInviteOthers: false, guestsCanSeeOtherGuests: false });
    expect(g.posts[1]!.body).toMatchObject({ attendees: [{ emailAddress: { address: "neha@example.com", name: "Neha Joshi" }, type: "required" }], hideAttendees: true });
    expect((await row(first)).meetingUrl).toBe("https://meet.google.com/ev-1");
    expect((await row(second)).meetingUrl).toBeNull();
    expect(g.told("neha@example.com")).toEqual(["invite ev_1", "invite ev_2"]);

    // Pushed again, even twice at once: no second event, no second invite.
    await Promise.all([push(first, g.f), push(first, g.f), push(second, g.f)]);
    expect(g.events).toHaveLength(2);
  });

  it("moving one updates its invite only", async () => {
    await as(owner, (tx) => rescheduleAppointment(tx, scope(), second, day(4, "12:00")));
    expect(await push(second, g.f, { moved: true })).toBe("moved");
    await as(owner, (tx) => rescheduleAppointment(tx, scope(), first, day(5, "09:30")));
    expect(await push(first, g.f, { moved: true })).toBe("moved");
    expect(g.live().map((e) => [e.id, e.start])).toEqual([["ev_1", day(5, "09:30").toISOString()], ["ev_2", day(4, "12:00").toISOString()]]);
    expect(g.told("neha@example.com").slice(2)).toEqual(["update ev_2", "update ev_1"]);
  });

  it("giving one to another person cancels the old invite and sends the new one, once", async () => {
    await team(firstCal, asha, ravi);
    await as(owner, (tx) => reassignAppointment(tx, scope(), first, ravi));
    const before = g.notices.length;
    expect(await push(first, g.f, { rehost: true })).toBe("created");
    await push(first, g.f, { rehost: true });
    expect(g.notices.slice(before)).toEqual([
      { to: "neha@example.com", what: "cancel", event: "ev_1" },
      { to: "neha@example.com", what: "invite", event: "ev_3" },
    ]);
    expect(g.live()).toMatchObject([
      { id: "ev_2", account: "ravi@outlook.com" },
      { id: "ev_3", account: "ravi@outlook.com", guests: ["neha@example.com"], start: day(5, "09:30").toISOString() },
    ]);
    expect(g.live()[1]!.text).toContain("With: Ravi Kumar");
    expect(await row(first)).toMatchObject({ externalEventId: "ev_3", externalOwnerUserId: ravi });
    // And back to Google.
    await as(owner, (tx) => reassignAppointment(tx, scope(), first, asha));
    await push(first, g.f, { rehost: true });
    expect(g.live().map((e) => `${e.account} ${e.guests}`)).toEqual(["ravi@outlook.com neha@example.com", "asha@gmail.com neha@example.com"]);
  });

  it("cancelling one cancels its invite and leaves the other", async () => {
    const before = g.notices.length;
    await server((tx) => cancelManagedAppointment(tx, manageToken(first)));
    expect(await push(first, g.f)).toBe("removed");
    expect(g.notices.slice(before)).toEqual([{ to: "neha@example.com", what: "cancel", event: "ev_4" }]);
    expect(g.live().map((e) => e.id)).toEqual(["ev_2"]);
    await as(owner, (tx) => setAppointmentStatus(tx, subAccountId, second, "cancelled"));
    expect(await push(second, g.f)).toBe("removed");
    expect(g.live()).toEqual([]);
  });
});

describe("who gets the invite", () => {
  it("nobody when it's off or there's no valid email, and the host's event is still made", async () => {
    const g = fakeCalendars();
    const cal = await makeCalendar("No invite", { inviteBooker: false });
    await team(cal, asha);
    await push(await book(cal, day(6, "10:00"), { name: "Off", email: "off@example.com" }), g.f);
    const on = await makeCalendar("Phone only");
    await team(on, asha);
    const phone = await as(owner, (tx) => createContact(tx, scope(), { firstName: "Phone", lastName: "", email: "", phone: "+91 98200 11111" } as Parameters<typeof createContact>[2]));
    const noEmail = await as(owner, (tx) => bookAppointmentForContact(tx, scope(), { calendarId: on, contactId: phone.id, startsAt: day(6, "11:00"), notes: "", hostUserId: asha, sendConfirmation: true }));
    await push(noEmail.appointmentId, g.f);
    const odd = await book(on, day(6, "12:00"), { name: "Odd", email: "odd@example.com" });
    await t.admin.update(appointments).set({ bookerEmail: "no good address" }).where(eq(appointments.id, odd));
    await push(odd, g.f);
    expect(g.live()).toHaveLength(3);
    expect(g.notices).toEqual([]);
    for (const p of g.posts) {
      expect(p.body).not.toHaveProperty("attendees");
      expect(p.url).not.toContain("sendUpdates");
    }
  });

  it("the address they booked with, without showing what another contact has on file", async () => {
    const g = fakeCalendars();
    const cal = await makeCalendar("Same phone");
    await team(cal, asha);
    await book(cal, day(7, "10:00"), { name: "Priya Sharma", email: "priya@example.com", phone: "+91 98200 22222" });
    const other = await book(cal, day(7, "11:00"), { name: "Someone", email: "someone@else.example", phone: "+91 98200 22222" });
    // Matched by phone or not, the invite is for the address typed and shows nothing of Priya's.
    await t.admin.update(appointments).set({ contactId: (await t.admin.select({ id: contacts.id }).from(contacts).where(eq(contacts.email, "priya@example.com")))[0]!.id }).where(eq(appointments.id, other));
    await push(other, g.f);
    expect(g.live()).toMatchObject([{ guests: ["someone@else.example"], title: "Same phone: Someone" }]);
    expect(g.live()[0]!.text).not.toMatch(/priya|22222|Sharma/i);
  });

  it("keeps the team's own notes out of it, and the visitor's in", async () => {
    const g = fakeCalendars();
    const cal = await makeCalendar("Notes");
    await team(cal, asha);
    const mine = await book(cal, day(8, "10:00"), { name: "Tara Iyer", email: "tara@example.com", notes: "I have a question" });
    const contactId = (await row(mine)).contactId!;
    const { appointmentId } = await as(owner, (tx) => bookAppointmentForContact(tx, scope(), { calendarId: cal, contactId, startsAt: day(8, "12:00"), notes: "Haggles on price", hostUserId: asha, sendConfirmation: true }));
    await push(mine, g.f);
    await push(appointmentId, g.f);
    expect(g.live().map((e) => e.guests)).toEqual([["tara@example.com"], ["tara@example.com"]]);
    expect(g.live()[0]!.text).toContain("I have a question");
    expect(g.live()[1]!.text).not.toContain("Haggles");
  });

  it("an address the provider refuses doesn't cost the host the event", async () => {
    const g = fakeCalendars({ refuse: "bad@example.com" });
    const cal = await makeCalendar("Refused", { meetingLink: "google_meet" });
    await team(cal, asha);
    const id = await book(cal, day(9, "10:00"), { name: "Bad", email: "bad@example.com" });
    expect(await push(id, g.f)).toBe("created");
    expect(g.live()).toMatchObject([{ guests: [] }]);
    expect((await row(id)).meetingUrl).toMatch(/^https:\/\/meet/);
    const [conn] = await t.admin.execute<{ last_error: string }>(sql`select last_error from public.user_calendar_connections where user_id = ${asha}::uuid`);
    expect(conn!.last_error).toContain("Couldn't send the calendar invite");
  });

  it("in the calendar's own connected calendar, a new host updates the same invite", async () => {
    const g = fakeCalendars();
    const cal = await makeCalendar("Shared");
    await team(cal, asha, ravi);
    await as(owner, (tx) => saveCalendarConnection(tx, { ...scope(), calendarId: cal }, "google", { refreshToken: "r", accessToken: "front@desk.example", expiresAt: new Date(Date.now() + 86_400_000), email: "front@desk.example" }));
    const id = await book(cal, day(10, "10:00"), { name: "Shared Guest", email: "guest@example.com" });
    await push(id, g.f);
    const from = (await row(id)).assignedUserId!;
    await as(owner, (tx) => reassignAppointment(tx, scope(), id, from === asha ? ravi : asha));
    expect(await push(id, g.f, { rehost: true })).toBe("moved");
    expect(g.live()).toMatchObject([{ id: "ev_1", account: "front@desk.example" }]);
    expect(g.live()[0]!.text).toContain(`With: ${from === asha ? "Ravi Kumar" : "Asha Nair"}`);
    expect(g.told("guest@example.com")).toEqual(["invite ev_1", "update ev_1"]);
  });
});

describe("extra invitees", () => {
  it.each([["google", () => asha, "asha@gmail.com"], ["microsoft", () => ravi, "ravi@outlook.com"]] as const)("get a free copy that follows the booking (%s)", async (_provider, host, account) => {
    const g = fakeCalendars();
    // The host's own address and the booker's are skipped: they have the booking itself.
    const cal = await makeCalendar(`Extras ${account}`, { location: "MG Road", extraInvitees: ["boss@example.com", account, "ops@example.com", "booker@example.com"] });
    await team(cal, host());
    const id = await book(cal, day(11, "10:00"), { name: "Extra Booker", email: "booker@example.com" });
    await push(id, g.f);
    expect(g.live()).toMatchObject([
      { id: "ev_1", guests: ["booker@example.com"], free: false },
      { id: "ev_2", guests: ["boss@example.com", "ops@example.com"], free: true, start: day(11, "10:00").toISOString(), location: "MG Road" },
    ]);
    expect((await row(id)).copyEventId).toBe("ev_2");

    await as(owner, (tx) => rescheduleAppointment(tx, scope(), id, day(11, "15:00")));
    await push(id, g.f, { moved: true });
    expect(g.live().map((e) => e.start)).toEqual([day(11, "15:00").toISOString(), day(11, "15:00").toISOString()]);

    await as(owner, (tx) => setAppointmentStatus(tx, subAccountId, id, "cancelled"));
    await push(id, g.f);
    expect(g.live()).toEqual([]);
    expect(g.told("boss@example.com")).toEqual(["invite ev_2", "update ev_2", "cancel ev_2"]);
    expect(g.told("booker@example.com")).toEqual(["invite ev_1", "update ev_1", "cancel ev_1"]);
    expect((await row(id)).copyEventId).toBeNull();
  });

  it("carry the booking's Meet link, move to the new host's calendar, and follow a move made in Google", async () => {
    const g = fakeCalendars();
    const cal = await makeCalendar("Extras move", { meetingLink: "google_meet", extraInvitees: "boss@example.com" });
    await team(cal, asha);
    const id = await book(cal, day(12, "10:00"), { name: "Mover", email: "mover@example.com" });
    await push(id, g.f);
    expect(g.live()[1]).toMatchObject({ free: true, location: "https://meet.google.com/ev-1" });

    // The host drags the booking's event to another time; the copy goes along.
    Object.assign(g.live()[0]!, { start: day(12, "18:00").toISOString(), end: new Date(day(12, "18:00").getTime() + 30 * 60_000).toISOString() });
    await t.admin.update(appointments).set({ externalCheckedAt: null }).where(eq(appointments.id, id));
    await runExternalMoves(server, { fetch: g.f });
    expect((await row(id)).startsAt).toEqual(day(12, "18:00"));
    expect(g.live()[1]!.start).toBe(day(12, "18:00").toISOString());

    await team(cal, asha, ravi);
    await as(owner, (tx) => reassignAppointment(tx, scope(), id, ravi));
    await push(id, g.f, { rehost: true });
    expect(g.live()).toMatchObject([
      { account: "ravi@outlook.com", guests: ["mover@example.com"], free: false },
      { account: "ravi@outlook.com", guests: ["boss@example.com"], free: true },
    ]);
    expect(g.told("boss@example.com")).toEqual(["invite ev_2", "update ev_2", "cancel ev_2", "invite ev_4"]);
  });

  it("never block the slots of a team member who gets the copies", async () => {
    const g = fakeCalendars();
    // Ravi and Asha take calls on their own calendar; both get copies of someone else's bookings.
    const theirs = await makeCalendar("Their own calls");
    await team(theirs, asha, ravi);
    const cal = await makeCalendar("Sales calls", { extraInvitees: ["ravi@outlook.com", "asha@gmail.com"] });
    await as(owner, (tx) => saveCalendarConnection(tx, { ...scope(), calendarId: cal }, "google", { refreshToken: "r", accessToken: "sales@example.com", expiresAt: new Date(Date.now() + 86_400_000), email: "sales@example.com" }));
    await push(await book(cal, day(13, "10:00"), { name: "Lead", email: "lead@example.com" }), g.f);
    expect(g.live()[1]).toMatchObject({ guests: ["ravi@outlook.com", "asha@gmail.com"], free: true });
    const range = [new Date(), new Date(Date.now() + 30 * 86_400_000)] as const;
    const members = await server((tx) => memberExternalBusy(tx, theirs, ...range, g.f));
    expect(members.size).toBe(2);
    expect([...members.values()].flat()).toEqual([]);
    // The booking itself still blocks the calendar it's in, once.
    expect(await server((tx) => externalBusy(tx, cal, ...range, g.f))).toHaveLength(1);
    // And their own page still takes that very time, for both of them.
    await book(theirs, day(13, "10:00"), { name: "One", email: "one@example.com" });
    await book(theirs, day(13, "10:00"), { name: "Two", email: "two@example.com" });
  });
});

describe("messages are about the booking that started them", () => {
  const mails: MailMessage[] = [];
  const teamMails: { to: string; subject: string; text: string }[] = [];
  let n = 0;
  const transport: TransportFactory = () => ({ verify: async () => {}, sendMail: async (m) => (mails.push(m), { messageId: `<${++n}@t>` }) });
  const LINE = "{{appointment.start_time}} | {{appointment.calendar_name}} | {{appointment.host_name}} | {{appointment.meeting_link}}";
  const say = (id: string, subject: string): WorkflowStep => ({ id, type: "send_email", subject, body: LINE }) as WorkflowStep;
  const wait = (id: string, amount: number, when: "before" | "after" = "before"): WorkflowStep =>
    ({ id, type: "wait_event", amount, unit: "hours", when, source: "appointment", ref: "", ifPassed: "skip_messages", time: "09:00", timezone: "Asia/Kolkata" }) as WorkflowStep;
  const when = (d: Date) => new RegExp(d.toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" }).replace(/\s/g, "\\s"), "i");
  const sent = (subject: string) => mails.filter((m) => m.subject === subject).map((m) => String(m.text ?? m.html));
  const tick = (now?: Date) => runDueWorkflows(server, { transport, notify: async (m) => (teamMails.push(m), "id"), ...(now ? { now: () => now } : {}) });
  const made: string[] = [];
  const automation = async (name: string, trigger: Record<string, unknown>, steps: WorkflowStep[]) => {
    const id = await as(owner, (tx) => createWorkflow(tx, scope(), name));
    await as(owner, (tx) => saveWorkflow(tx, subAccountId, id, { name, trigger: { calendarId: null, calendarIds: [], ...trigger }, steps } as unknown as Parameters<typeof saveWorkflow>[3]));
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, id, "active"));
    made.push(id);
    return id;
  };
  const runs = (wid: string) => t.admin.select().from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, wid)).orderBy(workflowEnrollments.enrolledAt);
  /** The moment a waiting run is due: the runner takes it now, with the clock at that time. */
  const wake = async (runId: string, at: Date) => {
    await t.admin.update(workflowEnrollments).set({ nextRunAt: new Date(Date.now() - 1000) }).where(eq(workflowEnrollments.id, runId));
    await tick(at);
  };
  let one: string;
  let two: string;

  beforeAll(async () => {
    await as(owner, (tx) => connectEmailChannel(tx, scope(), { address: "hi@smile.in", displayName: "Smile", host: "smtp.test", port: 465, user: "u", password: "p" }, transport));
    one = await makeCalendar("Call with Asha");
    two = await makeCalendar("Call with Ravi");
    await team(one, asha);
    await team(two, ravi);
  });
  beforeEach(async () => {
    mails.length = 0;
    for (const id of made.splice(0)) await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, id, "draft")).catch(() => undefined);
  });
  const withLink = async (cal: string, at: Date, who: string, link: string) => {
    const id = await book(cal, at, { name: who, email: `${who.toLowerCase()}@example.com` });
    await t.admin.update(appointments).set({ meetingUrl: link }).where(eq(appointments.id, id));
    return id;
  };

  it("automations: each booking has its own run, confirmation and reminder", async () => {
    const wid = await automation("Booked", { type: "appointment_booked" }, [say("a", "Confirmed"), wait("w", 24), say("b", "Reminder")]);
    // The second one booked is the sooner one, and the other way round: neither order may matter.
    const late = await withLink(one, day(9, "15:00"), "Kabir", "https://meet.example/asha");
    await tick();
    const soon = await withLink(two, day(5, "11:00"), "Kabir", "https://meet.example/ravi");
    await tick();
    const [r1, r2] = await runs(wid);
    expect([r1!.appointmentId, r2!.appointmentId]).toEqual([late, soon]);
    const [c1, c2] = sent("Confirmed");
    expect(c1).toContain("Call with Asha | Asha Nair | https://meet.example/asha");
    expect(c1).toMatch(when(day(9, "15:00")));
    expect(c2).toContain("Call with Ravi | Ravi Kumar | https://meet.example/ravi");
    expect(c2).toMatch(when(day(5, "11:00")));
    // Each waits for its own time.
    const due = (x: typeof r1) => Math.round((x!.nextRunAt.getTime() + 5000) / 60_000);
    expect(due(r1)).toBe(Math.round(day(8, "15:00").getTime() / 60_000));
    expect(due(r2)).toBe(Math.round(day(4, "11:00").getTime() / 60_000));
    await wake(r1!.id, day(8, "15:00"));
    await wake(r2!.id, day(4, "11:00"));
    const [m1, m2] = sent("Reminder");
    expect(m1).toContain("Call with Asha | Asha Nair | https://meet.example/asha");
    expect(m2).toContain("Call with Ravi | Ravi Kumar | https://meet.example/ravi");
    expect((await runs(wid)).every((r) => r.status === "completed")).toBe(true);
  });

  it("a waiting reminder follows its booking when it moves, and ends when it's cancelled", async () => {
    const wid = await automation("Follow", { type: "appointment_booked" }, [wait("w", 24), say("b", "Reminder")]);
    const a = await withLink(one, day(12, "15:00"), "Lina", "https://meet.example/a");
    const b = await withLink(two, day(10, "11:00"), "Lina", "https://meet.example/b");
    await tick();
    const [ra, rb] = await runs(wid);

    // Moved: the run looks again at once and waits for the new time.
    await as(owner, (tx) => rescheduleAppointment(tx, scope(), a, day(15, "18:00")));
    await tick();
    const moved = (await runs(wid)).find((r) => r.id === ra!.id)!;
    expect(Math.round((moved.nextRunAt.getTime() + 5000) / 60_000)).toBe(Math.round(day(14, "18:00").getTime() / 60_000));
    expect((await runs(wid)).find((r) => r.id === rb!.id)!.nextRunAt).toEqual(rb!.nextRunAt);

    // Given to someone else meanwhile: the reminder names them.
    await team(one, asha, ravi);
    await as(owner, (tx) => reassignAppointment(tx, scope(), a, ravi));
    // The other one is cancelled: its run ends without a word, and doesn't turn to the first.
    await as(owner, (tx) => setAppointmentStatus(tx, subAccountId, b, "cancelled"));
    await tick();
    expect(mails).toEqual([]);
    expect((await runs(wid)).find((r) => r.id === rb!.id)!.status).toBe("completed");

    await wake(ra!.id, day(14, "18:00"));
    expect(sent("Reminder")).toHaveLength(1);
    expect(sent("Reminder")[0]).toContain("Call with Asha | Ravi Kumar | https://meet.example/a");
    await team(one, asha);
  });

  it.each([["appointment_cancelled", "cancelled"], ["appointment_rescheduled", "moved"]] as const)("%s messages name that booking, with another one sooner", async (type, what) => {
    const wid = await automation(type, { type }, [say("a", "About")]);
    const who = what === "moved" ? "Mohan" : "Nisha";
    await withLink(one, day(3, what === "moved" ? "13:00" : "14:00"), who, "https://meet.example/sooner");
    const mine = await withLink(two, day(what === "moved" ? 20 : 21, "11:00"), who, "https://meet.example/mine");
    if (what === "moved") await as(owner, (tx) => rescheduleAppointment(tx, scope(), mine, day(20, "17:00")));
    else await as(owner, (tx) => setAppointmentStatus(tx, subAccountId, mine, "cancelled"));
    await tick();
    expect((await runs(wid)).map((r) => r.appointmentId)).toEqual([mine]);
    expect(sent("About")).toHaveLength(1);
    expect(sent("About")[0]).toContain("Call with Ravi | Ravi Kumar | https://meet.example/mine");
    if (what === "moved") expect(sent("About")[0]).toMatch(when(day(20, "17:00")));
  });

  it("other steps act on that booking too: notify the host, cancel it, start another automation", async () => {
    const other = await automation("Started", { type: "tag_added", tag: "never" }, [say("a", "From the other one")]);
    await automation("Steps", { type: "appointment_booked", calendarId: two }, [
      { id: "n", type: "notify_team", to: "admins", emails: "", userIds: [], subject: "Team note", body: LINE, includeLead: false, channel: "email", recipients: ["host"] } as unknown as WorkflowStep,
      { id: "s", type: "start_workflow", workflowId: other } as unknown as WorkflowStep,
      { id: "u", type: "update_appointment", status: "cancelled", calendarIds: [] } as unknown as WorkflowStep,
    ]);
    const sooner = await withLink(one, day(3, "16:00"), "Omkar", "https://meet.example/sooner");
    const mine = await withLink(two, day(22, "11:00"), "Omkar", "https://meet.example/mine");
    await tick();
    await tick();
    expect(sent("From the other one")[0]).toContain("https://meet.example/mine");
    expect([(await row(sooner)).status, (await row(mine)).status]).toEqual(["booked", "cancelled"]);
    expect(teamMails.map((m) => [m.to, m.subject])).toEqual([["ravi@example.com", "Team note"]]);
    expect(teamMails[0]!.text).toContain("Call with Ravi | Ravi Kumar | https://meet.example/mine");
  });

  it("a run that didn't start from a booking settles on the one it waits for", async () => {
    const wid = await automation("Tagged", { type: "tag_added", tag: "nurture" }, [wait("w", 24), say("b", "Reminder"), wait("x", 1, "after"), say("c", "How was it")]);
    const a = await withLink(one, day(16, "15:00"), "Pooja", "https://meet.example/first");
    const contactId = (await row(a)).contactId!;
    await t.admin.update(contacts).set({ tags: ["nurture"] }).where(eq(contacts.id, contactId));
    await tick();
    const [r] = await runs(wid);
    // A sooner booking made while it waits doesn't take over.
    await withLink(two, day(14, "11:00"), "Pooja", "https://meet.example/second");
    await wake(r!.id, day(15, "15:00"));
    expect(sent("Reminder")[0]).toContain("https://meet.example/first");
    await t.admin.update(appointments).set({ status: "completed" }).where(eq(appointments.id, a));
    await wake(r!.id, new Date(day(16, "16:00").getTime() + 60_000));
    expect(sent("How was it")[0]).toContain("https://meet.example/first");
  });

  it("merging two contacts keeps both bookings' runs", async () => {
    const wid = await automation("Merged", { type: "appointment_booked" }, [wait("w", 24), say("b", "Reminder")]);
    const a = await withLink(one, day(17, "15:00"), "Qadir", "https://meet.example/q1");
    const b = await withLink(two, day(18, "15:00"), "Qadir2", "https://meet.example/q2");
    await tick();
    await as(owner, async (tx) => mergeContacts(tx, (await row(a)).contactId!, [(await row(b)).contactId!]));
    expect((await runs(wid)).map((r) => [r.appointmentId, r.status])).toEqual([[a, "active"], [b, "active"]]);
  });

  it("the calendar's own confirmations and reminders: each booking gets its own, with its own link", async () => {
    for (const id of [one, two]) await as(owner, (tx) => updateCalendarNotifications(tx, subAccountId, id, { email: true, reminders: [60], reminderSubject: "Soon: {{calendar}}", confirmSubject: "Booked: {{calendar}}" } as Parameters<typeof updateCalendarNotifications>[3]));
    const a = await withLink(one, day(24, "15:00"), "Rhea", "https://meet.example/r1");
    const b = await withLink(two, day(23, "11:00"), "Rhea", "https://meet.example/r2");
    for (const id of [a, b]) await server((tx) => setAppointmentOrigin(tx, id, "https://book.test"));
    await runAppointmentReminders(server, { transport }, b);
    await runAppointmentReminders(server, { transport }, a);
    await runAppointmentReminders(server, { transport });
    const check = (subject: string, link: string, id: string, otherLink: string) => {
      const [text, ...more] = sent(subject).filter((x) => x.includes("https://book.test/book/manage/"));
      expect(more).toEqual([]);
      expect(text).toContain(link);
      expect(text).toContain(`/book/manage/${manageToken(id)}`);
      expect(text).not.toContain(otherLink);
    };
    check("Booked: Call with Asha", "https://meet.example/r1", a, "https://meet.example/r2");
    check("Booked: Call with Ravi", "https://meet.example/r2", b, "https://meet.example/r1");

    // An hour before each of them.
    for (const [id, mins] of [[a, 50], [b, 40]] as const) {
      await t.admin.execute(sql`update public.appointments set created_at = now() - interval '2 days', starts_at = now() + make_interval(mins => ${mins}::int), ends_at = now() + make_interval(mins => ${mins + 30}::int) where id = ${id}::uuid`);
    }
    await runAppointmentReminders(server, { transport });
    await runAppointmentReminders(server, { transport });
    check("Soon: Call with Asha", "https://meet.example/r1", a, "https://meet.example/r2");
    check("Soon: Call with Ravi", "https://meet.example/r2", b, "https://meet.example/r1");
    expect(await t.admin.select({ id: messages.id }).from(messages).where(inArray(messages.subject, ["Soon: Call with Asha", "Soon: Call with Ravi"]))).toHaveLength(2);
  });
});
