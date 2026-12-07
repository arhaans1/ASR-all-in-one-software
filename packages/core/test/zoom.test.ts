import { appointments, subAccountMembers, withAnon, withService, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  availableSlots,
  bookAppointment,
  composioUserId,
  createAgency,
  createCalendar,
  createSubAccount,
  disconnectMyZoom,
  finishZoomConnection,
  getCalendar,
  getManagedAppointment,
  getMyZoomConnection,
  getPublicCalendar,
  manageToken,
  pushAppointment,
  resetZoomAuthConfigCache,
  saveCalendarTeam,
  setAppointmentStatus,
  startZoomConnection,
  updateCalendar,
  zoomAuthConfigId,
  zoomFailureReason,
  ComposioError,
  zoomStartUrl,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let asha: string;
let agencyId: string;
let subAccountId: string;
let calendarId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const visitor = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);

const ZOOM_ID = 85212345678901; // more than 32 bits: kept as text
const JOIN = "https://us06web.zoom.us/j/85212345678901?pwd=abc";
const START = "https://us06web.zoom.us/s/85212345678901?zak=fresh";

/** A fake Composio: auth configs, connection links, accounts and the Zoom tools. */
function fakeComposio(opts: { accountStatus?: string; accountUser?: (u: string) => string } = {}) {
  const calls: { method: string; path: string; key: string | null; body: Record<string, unknown> | null }[] = [];
  const linkedUser = new Map<string, string>();
  const f = (async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
    const method = init?.method ?? "GET";
    calls.push({ method, path: u.pathname + u.search, key: new Headers(init?.headers).get("x-api-key"), body });
    if (u.pathname === "/api/v3.1/auth_configs" && method === "GET") return Response.json({ items: [] });
    if (u.pathname === "/api/v3.1/auth_configs" && method === "POST") return Response.json({ toolkit: { slug: "zoom" }, auth_config: { id: "ac_zoom", is_composio_managed: true } }, { status: 201 });
    if (u.pathname === "/api/v3.1/connected_accounts/link") {
      const id = `ca_${linkedUser.size + 1}`;
      linkedUser.set(id, String(body!.user_id));
      return Response.json({ link_token: "lt", redirect_url: `https://connect.composio.dev/link/${id}`, expires_at: "x", connected_account_id: id }, { status: 201 });
    }
    const acc = u.pathname.match(/^\/api\/v3\.1\/connected_accounts\/(ca_\d+)$/);
    if (acc && method === "GET") {
      const user = linkedUser.get(acc[1]!) ?? "nobody";
      return Response.json({ id: acc[1], status: opts.accountStatus ?? "ACTIVE", user_id: opts.accountUser ? opts.accountUser(user) : user });
    }
    if (acc && method === "DELETE") return Response.json({ success: true });
    const tool = u.pathname.match(/^\/api\/v3\.1\/tools\/execute\/(\w+)$/)?.[1];
    if (tool === "ZOOM_CREATE_A_MEETING") return Response.json({ successful: true, error: null, data: { id: ZOOM_ID, join_url: JOIN, start_url: "https://zoom.us/s/stale" } });
    if (tool === "ZOOM_GET_A_MEETING") return Response.json({ successful: true, error: null, data: { id: ZOOM_ID, join_url: JOIN, start_url: START } });
    if (tool === "ZOOM_UPDATE_A_MEETING" || tool === "ZOOM_DELETE_A_MEETING") return Response.json({ successful: true, error: null, data: {} });
    return new Response("not found", { status: 404 });
  }) as unknown as typeof fetch;
  return { calls, f };
}

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  asha = await t.createUser("asha@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: asha, role: "user", modules: ["calendars"] });
  calendarId = await as(owner, (tx) => createCalendar(tx, { agencyId, subAccountId, userId: owner }, "Consult"));
  const cal = (await as(owner, (tx) => getCalendar(tx, subAccountId, calendarId)))!;
  const allDay = { start: "00:00", end: "23:30" };
  await as(owner, (tx) =>
    updateCalendar(tx, subAccountId, calendarId, { ...cal, minNoticeMinutes: 0, meetingLink: "zoom", weeklyHours: { mon: [allDay], tue: [allDay], wed: [allDay], thu: [allDay], fri: [allDay], sat: [allDay], sun: [allDay] } }),
  );
});

afterAll(async () => {
  await t?.cleanup();
  delete process.env.COMPOSIO_API_KEY;
});

beforeEach(() => {
  process.env.COMPOSIO_API_KEY = "ck_test";
  delete process.env.COMPOSIO_ZOOM_AUTH_CONFIG_ID;
  resetZoomAuthConfigCache();
});

describe("connecting Zoom through Composio", () => {
  it("finds or creates the managed Zoom auth config once (or takes it from the env)", async () => {
    const c = fakeComposio();
    expect(await zoomAuthConfigId(c.f)).toBe("ac_zoom");
    expect(c.calls.map((x) => `${x.method} ${x.path}`)).toEqual(["GET /api/v3.1/auth_configs?toolkit_slug=zoom&is_composio_managed=true", "POST /api/v3.1/auth_configs"]);
    expect(c.calls[1]!.body).toEqual({ toolkit: { slug: "zoom" }, auth_config: { type: "use_composio_managed_auth" } });
    expect(c.calls[0]!.key).toBe("ck_test");
    await zoomAuthConfigId(c.f);
    expect(c.calls).toHaveLength(2); // cached
    process.env.COMPOSIO_ZOOM_AUTH_CONFIG_ID = "ac_env";
    expect(await zoomAuthConfigId(c.f)).toBe("ac_env");
  });

  it("skips a turned-off managed config, and a rejected API key is reported as a setup problem (not 'try again')", async () => {
    const calls: string[] = [];
    const list = (async (url: string, init?: RequestInit) => {
      calls.push(`${init?.method ?? "GET"} ${new URL(url).pathname}`);
      return Response.json({ items: [{ id: "ac_off", status: "DISABLED", is_composio_managed: true }, { id: "ac_on", status: "ENABLED", is_composio_managed: true }] });
    }) as typeof fetch;
    expect(await zoomAuthConfigId(list)).toBe("ac_on");
    expect(calls).toEqual(["GET /api/v3.1/auth_configs"]);
    resetZoomAuthConfigCache();
    const badKey = (async () => Response.json({ error: { message: "Invalid API key: ck_**abcd" } }, { status: 401 })) as unknown as typeof fetch;
    const err = await startZoomConnection(undefined as unknown as UserTx, owner, "https://app.test/api/zoom/callback", badKey).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ComposioError);
    expect((err as ComposioError).kind).toBe("key");
    expect(zoomFailureReason(err)).toBe("setup");
    expect(zoomFailureReason(new ComposioError("Composio: HTTP 502", 502))).toBe("retry");
    expect(zoomFailureReason(new Error("db down"))).toBe("retry");
    expect(await as(owner, (tx) => getMyZoomConnection(tx, owner))).toBeNull(); // nothing saved
  });

  it("each person gets their own Composio user id; a connection only counts when it's theirs and active", async () => {
    expect(composioUserId(owner)).toBe(`asr-${owner}`);
    const c = fakeComposio();
    const redirect = await as(owner, (tx) => startZoomConnection(tx, owner, "https://crm.asrmediapro.com/api/zoom/callback", c.f));
    expect(redirect).toBe("https://connect.composio.dev/link/ca_1");
    expect(c.calls.find((x) => x.path === "/api/v3.1/connected_accounts/link")!.body).toEqual({
      auth_config_id: "ac_zoom",
      user_id: `asr-${owner}`,
      callback_url: "https://crm.asrmediapro.com/api/zoom/callback",
    });
    expect(await as(owner, (tx) => getMyZoomConnection(tx, owner))).toMatchObject({ status: "pending" });
    expect(await as(asha, (tx) => getMyZoomConnection(tx, owner))).toBeNull(); // private

    // Composio says the account belongs to someone else: refused.
    const wrong = fakeComposio({ accountUser: () => "asr-someone-else" });
    await as(owner, (tx) => startZoomConnection(tx, owner, "https://x.test/cb", wrong.f));
    expect(await as(owner, (tx) => finishZoomConnection(tx, owner, wrong.f))).toBe("failed");
    const waiting = fakeComposio({ accountStatus: "INITIATED" });
    await as(owner, (tx) => startZoomConnection(tx, owner, "https://x.test/cb", waiting.f));
    expect(await as(owner, (tx) => finishZoomConnection(tx, owner, waiting.f))).toBe("pending");

    await as(owner, (tx) => startZoomConnection(tx, owner, "https://x.test/cb", c.f));
    expect(await as(owner, (tx) => finishZoomConnection(tx, owner, c.f))).toBe("connected");
    expect(await as(owner, (tx) => getMyZoomConnection(tx, owner))).toMatchObject({ status: "active" });
  });
});

describe("Zoom meetings for bookings", () => {
  it("makes the meeting in the host's Zoom (id kept as text), moves it, gives only the host a fresh start link, and deletes it on cancel", async () => {
    const c = fakeComposio();
    await as(owner, (tx) => startZoomConnection(tx, owner, "https://x.test/cb", c.f));
    await as(owner, (tx) => finishZoomConnection(tx, owner, c.f));
    const pub = (await visitor((tx) => getPublicCalendar(tx, calendarId)))!;
    const slots = [...availableSlots(pub, []).values()].flat();
    const { appointmentId } = await visitor((tx) => bookAppointment(tx, calendarId, { startsAt: slots[10]!.toISOString(), name: "Neha Joshi", email: "neha@example.com", phone: "", notes: "" }));
    expect(await server((tx) => pushAppointment(tx, appointmentId, c.f))).toBe("unchanged"); // no calendar connected; Zoom still made

    const create = c.calls.find((x) => x.path === "/api/v3.1/tools/execute/ZOOM_CREATE_A_MEETING")!;
    expect(create.body).toMatchObject({
      user_id: `asr-${owner}`,
      connected_account_id: expect.stringMatching(/^ca_/),
      arguments: { type: 2, topic: "Consult: Neha Joshi", start_time: slots[10]!.toISOString().replace(".000Z", "Z"), duration: 30, timezone: "Asia/Kolkata" },
    });
    const [row] = await t.admin.select().from(appointments).where(eq(appointments.id, appointmentId));
    expect(row).toMatchObject({ meetingProvider: "zoom", meetingExternalId: String(ZOOM_ID), meetingUrl: JOIN, meetingHostUserId: owner });
    expect(JSON.stringify(row)).not.toContain("zak="); // the start link is never stored
    expect((await server((tx) => getManagedAppointment(tx, manageToken(appointmentId))))!.meetingUrl).toBe(JOIN);

    // Pushing again doesn't make a second meeting.
    await server((tx) => pushAppointment(tx, appointmentId, c.f));
    expect(c.calls.filter((x) => x.path.endsWith("ZOOM_CREATE_A_MEETING"))).toHaveLength(1);

    // Moved: the Zoom meeting's time is updated.
    await t.admin.update(appointments).set({ startsAt: slots[14]!, endsAt: new Date(slots[14]!.getTime() + 30 * 60_000) }).where(eq(appointments.id, appointmentId));
    await server((tx) => pushAppointment(tx, appointmentId, c.f, { moved: true }));
    expect(c.calls.find((x) => x.path.endsWith("ZOOM_UPDATE_A_MEETING"))!.body!.arguments).toMatchObject({ meeting_id: String(ZOOM_ID), start_time: slots[14]!.toISOString().replace(".000Z", "Z") });

    // Only the host gets the start link, fetched fresh.
    await expect(server((tx) => zoomStartUrl(tx, appointmentId, asha, c.f))).rejects.toThrow("Only the host");
    expect(await server((tx) => zoomStartUrl(tx, appointmentId, owner, c.f))).toBe(START);

    await as(owner, (tx) => setAppointmentStatus(tx, subAccountId, appointmentId, "cancelled"));
    await server((tx) => pushAppointment(tx, appointmentId, c.f));
    expect(c.calls.find((x) => x.path.endsWith("ZOOM_DELETE_A_MEETING"))!.body!.arguments).toEqual({ meeting_id: String(ZOOM_ID) });
    const [after] = await t.admin.select().from(appointments).where(eq(appointments.id, appointmentId));
    expect(after).toMatchObject({ meetingProvider: null, meetingExternalId: null, meetingUrl: null });
  });

  it("round robin: the meeting goes in the assigned member's Zoom; no Zoom connected means no link (booking still works)", async () => {
    await as(owner, (tx) => saveCalendarTeam(tx, { agencyId, subAccountId }, calendarId, { kind: "round_robin", members: [{ userId: asha, priority: 1 }] }));
    const c = fakeComposio();
    const pub = (await visitor((tx) => getPublicCalendar(tx, calendarId)))!;
    const at = [...availableSlots(pub, []).values()].flat()[30]!;
    const { appointmentId } = await visitor((tx) => bookAppointment(tx, calendarId, { startsAt: at.toISOString(), name: "No Zoom", email: "nz@example.com", phone: "", notes: "" }));
    await server((tx) => pushAppointment(tx, appointmentId, c.f));
    expect(c.calls.some((x) => x.path.endsWith("ZOOM_CREATE_A_MEETING"))).toBe(false); // Asha hasn't connected Zoom
    const [row] = await t.admin.select().from(appointments).where(eq(appointments.id, appointmentId));
    expect(row).toMatchObject({ status: "booked", meetingUrl: null, assignedUserId: asha });

    await as(asha, (tx) => startZoomConnection(tx, asha, "https://x.test/cb", c.f));
    await as(asha, (tx) => finishZoomConnection(tx, asha, c.f));
    const later = [...availableSlots(pub, []).values()].flat()[34]!;
    const second = await visitor((tx) => bookAppointment(tx, calendarId, { startsAt: later.toISOString(), name: "With Zoom", email: "wz@example.com", phone: "", notes: "" }));
    await server((tx) => pushAppointment(tx, second.appointmentId, c.f));
    expect(c.calls.filter((x) => x.path.endsWith("ZOOM_CREATE_A_MEETING")).at(-1)!.body!.user_id).toBe(`asr-${asha}`);
    const [withZoom] = await t.admin.select().from(appointments).where(eq(appointments.id, second.appointmentId));
    expect(withZoom).toMatchObject({ meetingHostUserId: asha, meetingUrl: JOIN });
  });

  it("disconnecting removes the connection at Composio and here; without the API key nothing is called", async () => {
    const c = fakeComposio();
    await as(asha, (tx) => disconnectMyZoom(tx, asha, c.f));
    expect(c.calls.some((x) => x.method === "DELETE" && x.path.startsWith("/api/v3.1/connected_accounts/"))).toBe(true);
    expect(await as(asha, (tx) => getMyZoomConnection(tx, asha))).toBeNull();
    delete process.env.COMPOSIO_API_KEY;
    await expect(as(owner, (tx) => startZoomConnection(tx, owner, "https://x.test/cb", c.f))).rejects.toThrow("isn't switched on");
  });
});
