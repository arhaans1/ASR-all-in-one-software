import { withAnon, withService, withUser, type UserTx } from "@asr/db";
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
    if (url.endsWith("/events") && init?.method === "POST") return Response.json({ id: "gevt_1" });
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
    const created = g.calls.find((c) => c.url.endsWith("/events") && c.method === "POST")!;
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

  it("records errors instead of breaking booking, and can be disconnected", async () => {
    const broken = (async () => new Response("nope", { status: 500 })) as unknown as typeof fetch;
    await t.admin.execute(`update calendar_connections set access_expires_at = now() - interval '1 hour'` as never);
    expect(await server((tx) => externalBusy(tx, calendarId, new Date(), new Date(Date.now() + 86_400_000), broken))).toEqual([]);
    expect((await as(owner, (tx) => getCalendarConnection(tx, subAccountId, calendarId)))!.lastError).toContain("Couldn't connect");
    await as(owner, (tx) => disconnectCalendar(tx, subAccountId, calendarId));
    expect(await as(owner, (tx) => getCalendarConnection(tx, subAccountId, calendarId))).toBeNull();
  });
});
