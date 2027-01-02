import { appointments, userMeetingConnections, withAnon, withService, withUser, type UserTx } from "@asr/db";
import { and, eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  availableSlots,
  bookAppointment,
  createAgency,
  createCalendar,
  createSubAccount,
  disconnectMyCalendar,
  disconnectMyComposioGoogle,
  externalBusy,
  finishComposioGoogle,
  getCalendar,
  getManagedAppointment,
  getMyCalendarConnections,
  getMyComposioGoogle,
  getPublicCalendar,
  clearComposioBusyCache,
  googleCalendarAuthConfigId,
  googleConnectViaComposio,
  googleViaComposio,
  hostCalendarStatus,
  manageToken,
  pullExternalMove,
  pushAppointment,
  resetComposioAuthConfigCache,
  saveMyCalendarConnection,
  setAppointmentStatus,
  startComposioGoogle,
  updateCalendar,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let other: string;
let agencyId: string;
let subAccountId: string;
let calendarId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const visitor = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);

const MEET = "https://meet.google.com/abc-defg-hij";
const GCAL = "https://www.googleapis.com/calendar/v3";

type Call = { method: string; path: string; body: Record<string, unknown> | null; direct?: boolean };

/** A fake Composio (auth configs, links, accounts, proxy to Google Calendar) and a fake Google for direct calls. */
function fake(opts: { busy?: { start: string; end: string }[]; eventStart?: string; eventEnd?: string; createStatus?: number } = {}) {
  const calls: Call[] = [];
  const linkedUser = new Map<string, string>();
  const google = (method: string, endpoint: string): { status: number; data: unknown } => {
    if (endpoint === `${GCAL}/calendars/primary` && method === "GET") return { status: 200, data: { id: "owner@gmail.com", summary: "Owner" } };
    if (endpoint === `${GCAL}/freeBusy`) return { status: 200, data: { calendars: { primary: { busy: opts.busy ?? [] } } } };
    if (endpoint.startsWith(`${GCAL}/calendars/primary/events`) && method === "POST")
      return opts.createStatus ? { status: opts.createStatus, data: { error: { message: "nope" } } } : { status: 200, data: { id: "ev_1", hangoutLink: MEET, conferenceData: { entryPoints: [{ entryPointType: "video", uri: MEET }] } } };
    if (endpoint === `${GCAL}/calendars/primary/events/ev_1?sendUpdates=all` && method === "PATCH") return { status: 200, data: { id: "ev_1" } };
    if (endpoint === `${GCAL}/calendars/primary/events/ev_1?sendUpdates=all` && method === "DELETE") return { status: 204, data: null };
    if (endpoint === `${GCAL}/calendars/primary/events/ev_1` && method === "GET")
      return { status: 200, data: { id: "ev_1", status: "confirmed", start: { dateTime: opts.eventStart }, end: { dateTime: opts.eventEnd } } };
    return { status: 404, data: { error: "not found" } };
  };
  const f = (async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
    const method = init?.method ?? "GET";
    if (u.hostname === "www.googleapis.com") {
      calls.push({ method, path: url, body, direct: true });
      const r = google(method, url);
      return r.status === 204 ? new Response(null, { status: 204 }) : Response.json(r.data, { status: r.status });
    }
    calls.push({ method, path: u.pathname + u.search, body });
    if (u.pathname === "/api/v3.1/auth_configs" && method === "GET") return Response.json({ items: [] });
    if (u.pathname === "/api/v3.1/auth_configs" && method === "POST") return Response.json({ auth_config: { id: "ac_gcal" } }, { status: 201 });
    if (u.pathname === "/api/v3.1/connected_accounts/link") {
      const id = `ca_${linkedUser.size + 1}`;
      linkedUser.set(id, String(body!.user_id));
      return Response.json({ redirect_url: `https://connect.composio.dev/link/${id}`, connected_account_id: id }, { status: 201 });
    }
    const acc = u.pathname.match(/^\/api\/v3\.1\/connected_accounts\/(ca_\d+)$/);
    if (acc && method === "GET") return Response.json({ id: acc[1], status: "ACTIVE", user_id: linkedUser.get(acc[1]!) ?? "nobody" });
    if (acc && method === "DELETE") return Response.json({ success: true });
    if (u.pathname === "/api/v3.1/tools/execute/proxy" && method === "POST") return Response.json({ ...google(String(body!.method), String(body!.endpoint)), headers: {} });
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
  const proxied = () => calls.filter((c) => c.path === "/api/v3.1/tools/execute/proxy").map((c) => c.body as { endpoint: string; method: string; body?: Record<string, unknown>; connected_account_id: string; user_id: string });
  return { calls, f, proxied };
}

async function connect(userId: string, c = fake()) {
  await as(userId, (tx) => startComposioGoogle(tx, userId, "https://crm.asrmediapro.com/api/google-calendar/callback", c.f));
  return as(userId, (tx) => finishComposioGoogle(tx, userId, c.f));
}

const slotsNow = async () => [...availableSlots((await visitor((tx) => getPublicCalendar(tx, calendarId)))!, []).values()].flat();

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  other = await t.createUser("other@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
  calendarId = await as(owner, (tx) => createCalendar(tx, { agencyId, subAccountId, userId: owner }, "Strategy Call"));
  const cal = (await as(owner, (tx) => getCalendar(tx, subAccountId, calendarId)))!;
  const allDay = { start: "00:00", end: "23:30" };
  await as(owner, (tx) =>
    updateCalendar(tx, subAccountId, calendarId, { ...cal, minNoticeMinutes: 0, meetingLink: "google_meet", weeklyHours: { mon: [allDay], tue: [allDay], wed: [allDay], thu: [allDay], fri: [allDay], sat: [allDay], sun: [allDay] } }),
  );
});

afterAll(async () => {
  await t?.cleanup();
  delete process.env.COMPOSIO_API_KEY;
  delete process.env.GOOGLE_CALENDAR_VIA_COMPOSIO;
});

beforeEach(() => {
  process.env.COMPOSIO_API_KEY = "ck_test";
  delete process.env.GOOGLE_CALENDAR_VIA_COMPOSIO;
  delete process.env.COMPOSIO_GOOGLE_CALENDAR_AUTH_CONFIG_ID;
  resetComposioAuthConfigCache();
  clearComposioBusyCache();
});

describe("connecting Google Calendar through Composio", () => {
  it("is on with the Composio key unless GOOGLE_CALENDAR_VIA_COMPOSIO turns it off", () => {
    expect(googleViaComposio({ COMPOSIO_API_KEY: "k" })).toBe(true);
    expect(googleViaComposio({ COMPOSIO_API_KEY: "k", GOOGLE_CALENDAR_VIA_COMPOSIO: "off" })).toBe(false);
    expect(googleViaComposio({ COMPOSIO_API_KEY: "k", GOOGLE_CALENDAR_VIA_COMPOSIO: "false" })).toBe(false);
    expect(googleViaComposio({ GOOGLE_CALENDAR_VIA_COMPOSIO: "on" })).toBe(false);
  });

  it("new connections go through ASR's own Google app once it's set, unless GOOGLE_CALENDAR_VIA_COMPOSIO=true forces Composio", () => {
    const app = { GOOGLE_OAUTH_CLIENT_ID: "gid", GOOGLE_OAUTH_CLIENT_SECRET: "gsecret" };
    expect(googleConnectViaComposio({ COMPOSIO_API_KEY: "k", ...app })).toBe(false);
    expect(googleConnectViaComposio({ COMPOSIO_API_KEY: "k", ...app, GOOGLE_CALENDAR_VIA_COMPOSIO: "true" })).toBe(true);
    expect(googleConnectViaComposio({ COMPOSIO_API_KEY: "k", ...app, GOOGLE_CALENDAR_VIA_COMPOSIO: "on" })).toBe(true);
    expect(googleConnectViaComposio({ COMPOSIO_API_KEY: "k" })).toBe(true); // no Google app: Composio
    expect(googleConnectViaComposio({ COMPOSIO_API_KEY: "k", GOOGLE_CALENDAR_VIA_COMPOSIO: "off" })).toBe(false);
    expect(googleConnectViaComposio({ ...app, GOOGLE_CALENDAR_VIA_COMPOSIO: "true" })).toBe(false); // no Composio key
    // existing Composio connections stay in use by default
    expect(googleViaComposio({ COMPOSIO_API_KEY: "k", ...app })).toBe(true);
  });

  it("uses the managed googlecalendar auth config; the connection is the person's own and notes their Google address", async () => {
    const c = fake();
    expect(await googleCalendarAuthConfigId(c.f)).toBe("ac_gcal");
    expect(c.calls.map((x) => `${x.method} ${x.path}`)).toEqual(["GET /api/v3.1/auth_configs?toolkit_slug=googlecalendar&is_composio_managed=true", "POST /api/v3.1/auth_configs"]);
    expect(c.calls[1]!.body).toEqual({ toolkit: { slug: "googlecalendar" }, auth_config: { type: "use_composio_managed_auth" } });

    const redirect = await as(owner, (tx) => startComposioGoogle(tx, owner, "https://crm.asrmediapro.com/api/google-calendar/callback", c.f));
    expect(redirect).toBe("https://connect.composio.dev/link/ca_1");
    expect(c.calls.find((x) => x.path === "/api/v3.1/connected_accounts/link")!.body).toEqual({
      auth_config_id: "ac_gcal",
      user_id: `asr-${owner}`,
      callback_url: "https://crm.asrmediapro.com/api/google-calendar/callback",
    });
    expect(await as(owner, (tx) => getMyComposioGoogle(tx, owner))).toMatchObject({ status: "pending", accountEmail: null });
    expect((await as(owner, (tx) => getMyCalendarConnections(tx, owner))).active).toBeNull(); // not finished yet

    expect(await as(owner, (tx) => finishComposioGoogle(tx, owner, c.f))).toBe("connected");
    expect(c.proxied().at(-1)).toMatchObject({ method: "GET", endpoint: `${GCAL}/calendars/primary`, connected_account_id: "ca_1", user_id: `asr-${owner}` });
    expect(await as(owner, (tx) => getMyCalendarConnections(tx, owner))).toMatchObject({ active: "composio_google", accountEmail: "owner@gmail.com", composioEnabled: true });
    expect(await as(other, (tx) => getMyComposioGoogle(tx, owner))).toBeNull(); // private (RLS)
    expect(await server((tx) => hostCalendarStatus(tx, calendarId))).toEqual([{ userId: owner, provider: "google", connection: "composio_google" }]);
  });
});

describe("bookings with Google Meet through Composio", () => {
  it("busy times come from the host's Google Calendar; the booking gets an event with a Meet link, moves with a reschedule and is removed on cancel", async () => {
    const slots = await slotsNow();
    const busy = { start: slots[5]!.toISOString(), end: new Date(slots[5]!.getTime() + 30 * 60_000).toISOString() };
    const c = fake({ busy: [busy] });
    const found = await server((tx) => externalBusy(tx, calendarId, new Date(), new Date(Date.now() + 7 * 86_400_000), c.f));
    expect(found.map((b) => b.start.toISOString())).toEqual([busy.start]);
    expect(c.proxied()[0]).toMatchObject({ method: "POST", endpoint: `${GCAL}/freeBusy`, body: { items: [{ id: "primary" }] } });
    // A reload within 2 minutes doesn't spend another Composio call.
    await server((tx) => externalBusy(tx, calendarId, new Date(), new Date(Date.now() + 7 * 86_400_000), c.f));
    expect(c.proxied().filter((p) => p.endpoint.endsWith("/freeBusy"))).toHaveLength(1);

    const { appointmentId } = await visitor((tx) => bookAppointment(tx, calendarId, { startsAt: slots[10]!.toISOString(), name: "Test Contact", email: "test@example.com", phone: "+919833778712", notes: "" }));
    expect(await server((tx) => pushAppointment(tx, appointmentId, c.f))).toBe("created");
    const create = c.proxied().find((p) => p.method === "POST" && p.endpoint.includes("/events"))!;
    expect(create.endpoint).toBe(`${GCAL}/calendars/primary/events?sendUpdates=all&conferenceDataVersion=1`);
    expect(create.body).toMatchObject({
      summary: "Strategy Call: Test Contact",
      start: { dateTime: slots[10]!.toISOString() },
      conferenceData: { createRequest: { requestId: appointmentId, conferenceSolutionKey: { type: "hangoutsMeet" } } },
    });
    expect(String(create.body!.description)).toContain("Phone: +919833778712");
    expect(c.calls.some((x) => x.direct)).toBe(false); // nothing went to Google without Composio
    const [row] = await t.admin.select().from(appointments).where(eq(appointments.id, appointmentId));
    expect(row).toMatchObject({ externalEventId: "ev_1", externalOwnerUserId: owner, meetingUrl: MEET });
    // The confirmation page (and messages, which read the same link) show the Meet link.
    expect((await server((tx) => getManagedAppointment(tx, manageToken(appointmentId))))!.meetingUrl).toBe(MEET);

    // Moves made in Google Calendar aren't polled through Composio (each check would be a metered call).
    const movedTo = slots[20]!;
    const moved = fake({ eventStart: movedTo.toISOString(), eventEnd: new Date(movedTo.getTime() + 30 * 60_000).toISOString() });
    expect(await server((tx) => pullExternalMove(tx, appointmentId, moved.f))).toBe("skipped");
    expect(moved.calls).toHaveLength(0);

    // Rescheduled here: the event moves.
    await t.admin.update(appointments).set({ startsAt: movedTo, endsAt: new Date(movedTo.getTime() + 30 * 60_000) }).where(eq(appointments.id, appointmentId));
    await server((tx) => pushAppointment(tx, appointmentId, c.f, { moved: true }));
    expect(c.proxied().find((p) => p.method === "PATCH")).toMatchObject({ endpoint: `${GCAL}/calendars/primary/events/ev_1?sendUpdates=all`, body: { start: { dateTime: movedTo.toISOString() } } });

    await as(owner, (tx) => setAppointmentStatus(tx, subAccountId, appointmentId, "cancelled"));
    expect(await server((tx) => pushAppointment(tx, appointmentId, c.f))).toBe("removed");
    expect(c.proxied().find((p) => p.method === "DELETE")).toMatchObject({ endpoint: `${GCAL}/calendars/primary/events/ev_1?sendUpdates=all` });
    const [after] = await t.admin.select().from(appointments).where(eq(appointments.id, appointmentId));
    expect(after).toMatchObject({ externalEventId: null, meetingUrl: null });
  });

  it("a Google error is noted on the connection and the booking still stands", async () => {
    const slots = await slotsNow();
    const c = fake({ createStatus: 403 });
    const { appointmentId } = await visitor((tx) => bookAppointment(tx, calendarId, { startsAt: slots[40]!.toISOString(), name: "Err", email: "err@example.com", phone: "", notes: "" }));
    expect(await server((tx) => pushAppointment(tx, appointmentId, c.f))).toBe("unchanged");
    expect((await as(owner, (tx) => getMyComposioGoogle(tx, owner)))!.lastError).toBe("Google returned 403");
    const [row] = await t.admin.select().from(appointments).where(eq(appointments.id, appointmentId));
    expect(row).toMatchObject({ status: "booked", externalEventId: null });
    // The next success clears it.
    await server((tx) => pushAppointment(tx, appointmentId, fake().f));
    expect((await as(owner, (tx) => getMyComposioGoogle(tx, owner)))!.lastError).toBeNull();
    await as(owner, (tx) => setAppointmentStatus(tx, subAccountId, appointmentId, "cancelled"));
    await server((tx) => pushAppointment(tx, appointmentId, fake().f));
  });
});

describe("provider switch", () => {
  it("a direct Google connection wins over Composio; the Composio row is kept", async () => {
    await as(owner, (tx) => saveMyCalendarConnection(tx, owner, "google", { refreshToken: "rt", accessToken: "at", expiresAt: new Date(Date.now() + 3_600_000), email: "owner@gmail.com" }));
    const c = fake();
    await server((tx) => externalBusy(tx, calendarId, new Date(), new Date(Date.now() + 86_400_000), c.f));
    expect(c.proxied()).toHaveLength(0);
    expect(c.calls.filter((x) => x.direct).map((x) => x.path)).toEqual([`${GCAL}/freeBusy`]);
    expect(await as(owner, (tx) => getMyCalendarConnections(tx, owner))).toMatchObject({ active: "google_direct", composioGoogle: { status: "active" } });
    expect(await server((tx) => hostCalendarStatus(tx, calendarId))).toEqual([{ userId: owner, provider: "google", connection: "google_direct" }]);
    await as(owner, (tx) => disconnectMyCalendar(tx, owner));
    expect((await as(owner, (tx) => getMyCalendarConnections(tx, owner))).active).toBe("composio_google"); // back to Composio, no reconnect
  });

  it("with ASR's own Google app set, an existing Composio connection keeps working but new ones aren't offered through Composio", async () => {
    process.env.GOOGLE_OAUTH_CLIENT_ID = "gid";
    process.env.GOOGLE_OAUTH_CLIENT_SECRET = "gsecret";
    try {
      const c = fake();
      await server((tx) => externalBusy(tx, calendarId, new Date(), new Date(Date.now() + 86_400_000), c.f));
      expect(c.proxied().map((x) => x.endpoint)).toEqual([`${GCAL}/freeBusy`]);
      expect(await as(owner, (tx) => getMyCalendarConnections(tx, owner))).toMatchObject({ active: "composio_google", composioEnabled: false, composioInUse: true });
      expect(await server((tx) => hostCalendarStatus(tx, calendarId))).toEqual([{ userId: owner, provider: "google", connection: "composio_google" }]);
      await expect(as(owner, (tx) => startComposioGoogle(tx, owner, "https://x.test/cb", c.f))).rejects.toThrow("isn't switched on");
      expect(await as(owner, (tx) => getMyComposioGoogle(tx, owner))).toMatchObject({ status: "active" }); // untouched
    } finally {
      delete process.env.GOOGLE_OAUTH_CLIENT_ID;
      delete process.env.GOOGLE_OAUTH_CLIENT_SECRET;
    }
  });

  it("GOOGLE_CALENDAR_VIA_COMPOSIO=off stops using and offering it without deleting anything", async () => {
    process.env.GOOGLE_CALENDAR_VIA_COMPOSIO = "off";
    const c = fake();
    expect(await server((tx) => externalBusy(tx, calendarId, new Date(), new Date(Date.now() + 86_400_000), c.f))).toEqual([]);
    expect(c.calls).toHaveLength(0);
    expect(await as(owner, (tx) => getMyCalendarConnections(tx, owner))).toMatchObject({ active: null, composioEnabled: false, composioInUse: false, composioGoogle: { status: "active" } });
    expect(await server((tx) => hostCalendarStatus(tx, calendarId))).toEqual([]);
    await expect(as(owner, (tx) => startComposioGoogle(tx, owner, "https://x.test/cb", c.f))).rejects.toThrow("isn't switched on");
  });

  it("disconnecting removes it at Composio and here", async () => {
    const c = fake();
    await as(owner, (tx) => disconnectMyComposioGoogle(tx, owner, c.f));
    expect(c.calls.some((x) => x.method === "DELETE" && x.path === "/api/v3.1/connected_accounts/ca_1")).toBe(true);
    expect(await t.admin.select().from(userMeetingConnections).where(and(eq(userMeetingConnections.userId, owner), eq(userMeetingConnections.provider, "google_calendar")))).toEqual([]);
    expect(await connect(owner)).toBe("connected"); // and can connect again
  });
});
