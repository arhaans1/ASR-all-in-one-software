import { calendarConnections, userCalendarConnections, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { decryptSecret, encryptSecret } from "./ai";
import type { Busy } from "./availability";
import { timeBlocks } from "./calendar-blocks";
import { composioProxy } from "./composio";
import { isPermissionDenied, UserFacingError } from "./errors";
import { eventTitle } from "./calendar-event-title";
import { syncZoomMeeting } from "./zoom";

/**
 * Two-way sync between a booking calendar and a Google or Microsoft (Outlook) calendar:
 * busy times there remove slots here, and bookings here become events there (removed again when
 * cancelled). Uses ASR's own OAuth apps (free); off until these are set:
 *   GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET
 *   MICROSOFT_OAUTH_CLIENT_ID, MICROSOFT_OAUTH_CLIENT_SECRET
 * Redirect URIs to register: https://<app>/api/calendar-oauth/google/callback and
 * https://<app>/api/calendar-oauth/microsoft/callback
 */
export type SyncProvider = "google" | "microsoft";
export const SYNC_PROVIDERS: Record<SyncProvider, string> = { google: "Google Calendar", microsoft: "Outlook / Microsoft 365" };

type OAuthApp = { clientId: string; clientSecret: string };

export function oauthApp(provider: SyncProvider, env: Record<string, string | undefined> = process.env): OAuthApp | null {
  const id = provider === "google" ? env.GOOGLE_OAUTH_CLIENT_ID : env.MICROSOFT_OAUTH_CLIENT_ID;
  const secret = provider === "google" ? env.GOOGLE_OAUTH_CLIENT_SECRET : env.MICROSOFT_OAUTH_CLIENT_SECRET;
  return id && secret ? { clientId: id, clientSecret: secret } : null;
}

const ENDPOINTS = {
  google: {
    authorize: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
    scope: "openid email https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.freebusy",
  },
  microsoft: {
    authorize: "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    token: "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    scope: "offline_access User.Read Calendars.ReadWrite",
  },
} as const;

// ── Signed OAuth state (so a callback can't be forged or replayed for another calendar) ──

/** `target: "user"`: connecting the person's own calendar (no booking calendar). */
export type OAuthState = { calendarId: string; subAccountId: string; userId: string; target?: "user"; exp: number; n: string };

function stateKey() {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw) throw new Error("APP_ENCRYPTION_KEY is not set");
  return createHmac("sha256", Buffer.from(raw, "base64")).update("calendar-oauth-state").digest();
}

export function signState(s: Omit<OAuthState, "exp" | "n">, now = Date.now()): string {
  const body = Buffer.from(JSON.stringify({ ...s, exp: now + 10 * 60_000, n: randomBytes(8).toString("hex") })).toString("base64url");
  return `${body}.${createHmac("sha256", stateKey()).update(body).digest("base64url")}`;
}

export function verifyState(state: string, now = Date.now()): OAuthState | null {
  const [body, sig] = state.split(".");
  if (!body || !sig) return null;
  const expected = createHmac("sha256", stateKey()).update(body).digest("base64url");
  if (sig.length !== expected.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const s = JSON.parse(Buffer.from(body, "base64url").toString()) as OAuthState;
    return s.exp > now ? s : null;
  } catch {
    return null;
  }
}

export function authorizeUrl(provider: SyncProvider, redirectUri: string, state: string, app = oauthApp(provider)) {
  if (!app) throw new UserFacingError(`${SYNC_PROVIDERS[provider]} sync isn't switched on yet.`);
  const p = new URLSearchParams({ client_id: app.clientId, redirect_uri: redirectUri, response_type: "code", scope: ENDPOINTS[provider].scope, state });
  if (provider === "google") {
    p.set("access_type", "offline");
    p.set("prompt", "consent");
  } else p.set("prompt", "select_account");
  return `${ENDPOINTS[provider].authorize}?${p}`;
}

async function tokenRequest(provider: SyncProvider, app: OAuthApp, params: Record<string, string>, f: typeof fetch) {
  const res = await f(ENDPOINTS[provider].token, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: app.clientId, client_secret: app.clientSecret, ...params }),
  });
  const body = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; error_description?: string; error?: string };
  if (!res.ok || !body.access_token) throw new UserFacingError(`Couldn't connect: ${body.error_description ?? body.error ?? res.status}`);
  return { accessToken: body.access_token, refreshToken: body.refresh_token ?? null, expiresAt: new Date(Date.now() + (body.expires_in ?? 3600) * 1000) };
}

/** Exchanges the OAuth code; returns tokens and the account's email. */
export async function exchangeCode(provider: SyncProvider, code: string, redirectUri: string, f: typeof fetch = fetch, app = oauthApp(provider)) {
  if (!app) throw new UserFacingError("Calendar sync isn't switched on.");
  const t = await tokenRequest(provider, app, { code, redirect_uri: redirectUri, grant_type: "authorization_code" }, f);
  if (!t.refreshToken) throw new UserFacingError("The calendar didn't grant offline access. Please try connecting again.");
  const me = await f(provider === "google" ? "https://openidconnect.googleapis.com/v1/userinfo" : "https://graph.microsoft.com/v1.0/me", {
    headers: { Authorization: `Bearer ${t.accessToken}` },
  });
  const info = (await me.json().catch(() => ({}))) as { email?: string; mail?: string; userPrincipalName?: string };
  return { ...t, refreshToken: t.refreshToken, email: (info.email ?? info.mail ?? info.userPrincipalName ?? "connected account").slice(0, 200) };
}

// ── Stored connection (managers, through RLS) ──────────────────────────────────────────

export async function getCalendarConnection(tx: UserTx, subAccountId: string, calendarId: string) {
  const [row] = await tx
    .select({
      provider: calendarConnections.provider,
      accountEmail: calendarConnections.accountEmail,
      lastError: calendarConnections.lastError,
      lastSyncedAt: calendarConnections.lastSyncedAt,
      createdAt: calendarConnections.createdAt,
    })
    .from(calendarConnections)
    .where(and(eq(calendarConnections.subAccountId, subAccountId), eq(calendarConnections.calendarId, calendarId)));
  return row ?? null;
}

export async function saveCalendarConnection(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string; calendarId: string; userId: string },
  provider: SyncProvider,
  tokens: { refreshToken: string; accessToken: string; expiresAt: Date; email: string },
) {
  const values = {
    provider,
    accountEmail: tokens.email,
    encryptedRefreshToken: encryptSecret(tokens.refreshToken),
    encryptedAccessToken: encryptSecret(tokens.accessToken),
    accessExpiresAt: tokens.expiresAt,
    lastError: null,
    connectedBy: scope.userId,
  };
  try {
    await tx
      .insert(calendarConnections)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, calendarId: scope.calendarId, ...values })
      .onConflictDoUpdate({ target: calendarConnections.calendarId, set: values });
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only admins can connect calendars.");
    throw error;
  }
}

export async function disconnectCalendar(tx: UserTx, subAccountId: string, calendarId: string) {
  await tx.delete(calendarConnections).where(and(eq(calendarConnections.subAccountId, subAccountId), eq(calendarConnections.calendarId, calendarId)));
}

// ── A person's own calendar (their own row, through RLS) ───────────────────────────────

export async function getMyCalendarConnection(tx: UserTx, userId: string) {
  const [row] = await tx
    .select({ provider: userCalendarConnections.provider, accountEmail: userCalendarConnections.accountEmail, lastError: userCalendarConnections.lastError, lastSyncedAt: userCalendarConnections.lastSyncedAt })
    .from(userCalendarConnections)
    .where(eq(userCalendarConnections.userId, userId));
  return row ?? null;
}

export async function saveMyCalendarConnection(tx: UserTx, userId: string, provider: SyncProvider, tokens: { refreshToken: string; accessToken: string; expiresAt: Date; email: string }) {
  const values = {
    provider,
    accountEmail: tokens.email,
    encryptedRefreshToken: encryptSecret(tokens.refreshToken),
    encryptedAccessToken: encryptSecret(tokens.accessToken),
    accessExpiresAt: tokens.expiresAt,
    lastError: null,
  };
  await tx.insert(userCalendarConnections).values({ userId, ...values }).onConflictDoUpdate({ target: userCalendarConnections.userId, set: values });
}

export async function disconnectMyCalendar(tx: UserTx, userId: string) {
  await tx.delete(userCalendarConnections).where(eq(userCalendarConnections.userId, userId));
}

// ── Server side (withService) ───────────────────────────────────────────────────────────

/**
 * Whether Google Calendar connections made through Composio's managed Google app are used: busy times, booking events,
 * Meet links, their status on My profile → Calendar and Disconnect. People connected that way while ASR's own Google
 * app waited for Google's verification keep working until they reconnect (directly) or disconnect. On when
 * COMPOSIO_API_KEY is set; GOOGLE_CALENDAR_VIA_COMPOSIO=off stops using them (rows stay; a person's direct Google
 * connection always wins anyway; events already made stay in their Google Calendar). Zoom is separate (zoom.ts).
 */
export const googleViaComposio = (env: Record<string, string | undefined> = process.env) =>
  !!env.COMPOSIO_API_KEY && !/^(off|0|false|no)$/i.test((env.GOOGLE_CALENDAR_VIA_COMPOSIO ?? "").trim());

/**
 * Whether a new "Connect Google Calendar" (or a reconnect) goes through Composio. By default it goes through ASR's own
 * Google app (/api/calendar-oauth/google/start?for=me) whenever that's set up; Composio only when it isn't, or when
 * GOOGLE_CALENDAR_VIA_COMPOSIO=true (on, 1, yes) forces it, and never once googleViaComposio() is off.
 */
export const googleConnectViaComposio = (env: Record<string, string | undefined> = process.env) =>
  googleViaComposio(env) && (/^(on|1|true|yes)$/i.test((env.GOOGLE_CALENDAR_VIA_COMPOSIO ?? "").trim()) || !oauthApp("google", env));

/** How a person's own calendar is connected: ASR's own OAuth app, or Google through Composio. */
export type CalendarConnectionProvider = "google_direct" | "composio_google" | "microsoft";

type ConnRow = { id: string; provider: SyncProvider; encrypted_refresh_token: string; encrypted_access_token: string | null; access_expires_at: string | Date | null };
/** A booking calendar's connection, or a person's own (`userId`), with our own tokens. */
type DirectConn = ConnRow & { via: "direct"; userId: string | null };
/** A person's own Google Calendar connected through Composio (Composio keeps the tokens). */
type ComposioConn = { via: "composio"; id: string; provider: "google"; userId: string; accountId: string; composioUserId: string };
type Conn = DirectConn | ComposioConn;

async function calendarConnection(tx: UserTx, calendarId: string): Promise<Conn | null> {
  const [row] = await tx.execute<ConnRow>(sql`select * from app.get_calendar_connection(${calendarId})`);
  return row ? { ...row, via: "direct", userId: null } : null;
}

type ComposioRow = { id: string; external_account_id: string; external_user_id: string; status: string };
const composioConn = (userId: string, r: Omit<ComposioRow, "status">): ComposioConn => ({
  via: "composio",
  id: r.id,
  provider: "google",
  userId,
  accountId: r.external_account_id,
  composioUserId: r.external_user_id,
});

/** A person's own calendar: their direct connection, else (while it's on) Google through Composio. */
async function userConnection(tx: UserTx, userId: string): Promise<Conn | null> {
  const [row] = await tx.execute<ConnRow>(sql`select * from app.get_user_calendar_connection(${userId}::uuid)`);
  if (row) return { ...row, via: "direct", userId };
  if (!googleViaComposio()) return null;
  const [g] = await tx.execute<ComposioRow>(sql`select * from app.get_user_meeting_connection(${userId}::uuid, 'google_calendar')`);
  return g && g.status === "active" ? composioConn(userId, g) : null;
}

async function noteResult(tx: UserTx, conn: Conn, error: string | null, access?: { token: string; expiresAt: Date }) {
  if (conn.via === "composio") {
    await tx.execute(sql`select app.set_meeting_connection_error(${conn.id}::uuid, ${error})`);
    return;
  }
  const token = access ? encryptSecret(access.token) : null;
  const expires = access?.expiresAt.toISOString() ?? null;
  await tx.execute(
    conn.userId
      ? sql`select app.save_user_calendar_tokens(${conn.id}, ${token}, ${expires}::timestamptz, ${error})`
      : sql`select app.save_calendar_tokens(${conn.id}, ${token}, ${expires}::timestamptz, ${error})`,
  );
}

async function accessToken(tx: UserTx, conn: DirectConn, f: typeof fetch): Promise<string> {
  if (conn.encrypted_access_token && conn.access_expires_at && new Date(conn.access_expires_at).getTime() > Date.now() + 60_000) {
    return decryptSecret(conn.encrypted_access_token);
  }
  const app = oauthApp(conn.provider);
  if (!app) throw new Error("Calendar sync is switched off");
  const t = await tokenRequest(conn.provider, app, { refresh_token: decryptSecret(conn.encrypted_refresh_token), grant_type: "refresh_token" }, f);
  await noteResult(tx, conn, null, { token: t.accessToken, expiresAt: t.expiresAt });
  return t.accessToken;
}

type ApiResult = { status: number; ok: boolean; data: unknown };

/**
 * One call to the connected calendar's API: with our own token, or through Composio's proxy (which adds the
 * person's Google credentials). Returns the provider's status and JSON body.
 */
async function calendarApi(
  tx: UserTx,
  conn: Conn,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  body: unknown,
  f: typeof fetch,
  headers: Record<string, string> = {},
): Promise<ApiResult> {
  if (conn.via === "composio") {
    const r = await composioProxy({ accountId: conn.accountId, composioUserId: conn.composioUserId }, method, url, body, f);
    let data = r.data;
    if (typeof data === "string") {
      try {
        data = JSON.parse(data);
      } catch {
        // not JSON
      }
    }
    return { status: r.status, ok: r.status >= 200 && r.status < 300, data };
  }
  const token = await accessToken(tx, conn, f);
  const res = await f(url, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text().catch(() => "");
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    // not JSON
  }
  return { status: res.status, ok: res.ok, data };
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

/** Composio busy lookups for 2 minutes (each is a metered call; booking pages reload often). */
const composioBusy = new Map<string, { at: number; busy: Busy[] }>();
const BUSY_TTL = 120_000;
export const clearComposioBusyCache = () => composioBusy.clear();

/** Busy times in one connected calendar. Never throws (problems are noted on the connection). */
async function busyIn(tx: UserTx, conn: Conn, from: Date, to: Date, f: typeof fetch): Promise<Busy[]> {
  const key = conn.via === "composio" ? `${conn.id}|${Math.floor(from.getTime() / 300_000)}|${Math.floor(to.getTime() / 3_600_000)}` : null;
  const hit = key ? composioBusy.get(key) : undefined;
  if (hit && Date.now() - hit.at < BUSY_TTL) return hit.busy;
  const busy = await lookUpBusy(tx, conn, from, to, f);
  if (key && busy) {
    if (composioBusy.size > 500) composioBusy.clear();
    composioBusy.set(key, { at: Date.now(), busy });
  }
  return busy ?? [];
}

/** null when the lookup failed (not cached). */
async function lookUpBusy(tx: UserTx, conn: Conn, from: Date, to: Date, f: typeof fetch): Promise<Busy[] | null> {
  try {
    let busy: Busy[];
    if (conn.provider === "google") {
      const res = await calendarApi(tx, conn, "POST", "https://www.googleapis.com/calendar/v3/freeBusy", { timeMin: from.toISOString(), timeMax: to.toISOString(), items: [{ id: "primary" }] }, f);
      if (!res.ok) throw new Error(`Google returned ${res.status}`);
      const body = (res.data ?? {}) as { calendars?: { primary?: { busy?: { start: string; end: string }[] } } };
      busy = (body.calendars?.primary?.busy ?? []).map((b) => ({ start: new Date(b.start), end: new Date(b.end) }));
    } else {
      const q = new URLSearchParams({ startDateTime: from.toISOString(), endDateTime: to.toISOString(), $select: "start,end,showAs,isCancelled", $top: "500" });
      const res = await calendarApi(tx, conn, "GET", `https://graph.microsoft.com/v1.0/me/calendarView?${q}`, undefined, f, { Prefer: 'outlook.timezone="UTC"' });
      if (!res.ok) throw new Error(`Microsoft returned ${res.status}`);
      const body = (res.data ?? {}) as { value?: { start: { dateTime: string }; end: { dateTime: string }; showAs?: string; isCancelled?: boolean }[] };
      busy = (body.value ?? [])
        .filter((e) => !e.isCancelled && e.showAs !== "free")
        .map((e) => ({ start: new Date(`${e.start.dateTime.replace(/Z$/, "")}Z`), end: new Date(`${e.end.dateTime.replace(/Z$/, "")}Z`) }));
    }
    return busy.filter((b) => !Number.isNaN(b.start.getTime()) && !Number.isNaN(b.end.getTime()));
  } catch (error) {
    console.error("calendar busy lookup failed", error);
    await noteResult(tx, conn, errorText(error)).catch(() => {});
    return null;
  }
}

type HostConnRow = ConnRow & { member_id: string | null; user_id: string };
type ComposioHostRow = Omit<ComposioRow, "status"> & { member_id: string | null; user_id: string };

/** Hosts' own connected calendars (owner, or each team member): direct ones, plus Google through Composio. */
async function hostConnections(tx: UserTx, calendarId: string): Promise<{ memberId: string | null; conn: Conn }[]> {
  const direct = await tx.execute<HostConnRow>(sql`select * from app.calendar_host_connections(${calendarId}::uuid)`).catch(() => [] as HostConnRow[]);
  const viaComposio = googleViaComposio()
    ? await tx.execute<ComposioHostRow>(sql`select * from app.calendar_google_composio_hosts(${calendarId}::uuid)`).catch(() => [] as ComposioHostRow[])
    : [];
  return [
    ...direct.map((r) => ({ memberId: r.member_id, conn: { ...r, via: "direct" as const, userId: r.user_id } })),
    ...viaComposio.map((r) => ({ memberId: r.member_id, conn: composioConn(r.user_id, r) })),
  ];
}

/**
 * Busy times that block the whole calendar: its own connected calendar, plus (one-person
 * calendar) the host's own connected calendar, plus time blocked off for the calendar or its
 * one-person host (docs/CALENDARS.md "Blocking off time"). Never throws.
 */
export async function externalBusy(tx: UserTx, calendarId: string, from: Date, to: Date, f: typeof fetch = fetch): Promise<Busy[]> {
  const conns: Conn[] = [];
  const own = await calendarConnection(tx, calendarId);
  if (own) conns.push(own);
  for (const r of await hostConnections(tx, calendarId)) if (!r.memberId) conns.push(r.conn);
  const [lists, blocks] = await Promise.all([Promise.all(conns.map((c) => busyIn(tx, c, from, to, f))), timeBlocks(tx, calendarId, from, to)]);
  return [...lists.flat(), ...blocks.whole];
}

/**
 * Round robin and collective: each member's busy times in their own connected calendar and the
 * time they blocked off, by member id. Never throws.
 */
export async function memberExternalBusy(tx: UserTx, calendarId: string, from: Date, to: Date, f: typeof fetch = fetch): Promise<Map<string, Busy[]>> {
  const rows = (await hostConnections(tx, calendarId)).filter((r) => r.memberId);
  const [lists, blocks] = await Promise.all([Promise.all(rows.map((r) => busyIn(tx, r.conn, from, to, f))), timeBlocks(tx, calendarId, from, to)]);
  const out = new Map(rows.map((r, i) => [r.memberId!, lists[i]!]));
  for (const [id, list] of blocks.byMember) out.set(id, [...(out.get(id) ?? []), ...list]);
  return out;
}

type SyncAppt = {
  id: string;
  calendar_id: string;
  status: string;
  starts_at: string | Date;
  ends_at: string | Date;
  notes: string | null;
  external_event_id: string | null;
  calendar_name: string;
  location: string | null;
  contact_name: string | null;
  contact_email: string | null;
  contact_phone: string | null;
  contact_first_name: string | null;
  contact_last_name: string | null;
  event_title: string | null;
  host_user_id: string | null;
  meeting_link: string;
  meeting_url: string | null;
  external_owner_user_id: string | null;
  meeting_provider: string | null;
  meeting_external_id: string | null;
  meeting_host_user_id: string | null;
  timezone: string;
};

/** Google's Meet link from an event (hangoutLink, or the video entry point). */
export function meetLinkOf(event: { hangoutLink?: string; conferenceData?: { entryPoints?: { entryPointType?: string; uri?: string }[] } }): string | null {
  const link = event.hangoutLink ?? event.conferenceData?.entryPoints?.find((e) => e.entryPointType === "video")?.uri ?? null;
  return link && link.startsWith("https://") ? link : null;
}

/**
 * Brings the external calendar in line with one appointment: creates the event when it's booked
 * (in the booking calendar's connected calendar, else the host's own; with a Google Meet link when
 * the calendar asks for one), moves it when the booking moves, and removes it when cancelled
 * (completed / no-show keep the event as a record; `removing`: it's about to be deleted). Never throws; problems are noted on the
 * connection.
 */
export async function pushAppointment(
  tx: UserTx,
  appointmentId: string,
  f: typeof fetch = fetch,
  opts: { moved?: boolean; removing?: boolean; rehost?: boolean } = {},
): Promise<"created" | "moved" | "removed" | "unchanged"> {
  const [a] = await tx.execute<SyncAppt>(sql`select * from app.get_appointment_for_sync(${appointmentId})`);
  if (!a) return "unchanged";
  // Now with someone else (the team changed it, or a round robin move picked another person): an event in the previous
  // person's own calendar, or a meeting in their Zoom, is taken away and made again for the new person.
  if ((opts.moved || opts.rehost) && !opts.removing && a.status === "booked") {
    const eventElsewhere = !!a.external_event_id && !!a.external_owner_user_id && a.external_owner_user_id !== a.host_user_id;
    const zoomElsewhere = a.meeting_provider === "zoom" && !!a.meeting_external_id && a.meeting_host_user_id !== a.host_user_id;
    if (eventElsewhere || zoomElsewhere) {
      await pushAppointment(tx, appointmentId, f, { removing: true });
      return pushAppointment(tx, appointmentId, f);
    }
    if (opts.rehost) return pushAppointment(tx, appointmentId, f);
  }
  // About to be deleted: take its event (and Zoom meeting) away as for a cancellation.
  if (opts.removing) a.status = "cancelled";
  // Zoom first (in the host's own Zoom account), so a new calendar event can carry its link.
  const zoomUrl = await syncZoomMeeting(tx, a, !!opts.moved, f);
  if (zoomUrl !== null || a.meeting_provider === "zoom") a.meeting_url = zoomUrl;
  const keepUrl = a.meeting_link === "zoom" || a.meeting_provider === "zoom" ? a.meeting_url : null;
  // The event lives where it was made; a new one goes to the calendar's connection, else the host's.
  const conn = a.external_event_id
    ? a.external_owner_user_id
      ? await userConnection(tx, a.external_owner_user_id)
      : await calendarConnection(tx, a.calendar_id)
    : ((await calendarConnection(tx, a.calendar_id)) ?? (a.host_user_id ? await userConnection(tx, a.host_user_id) : null));
  if (!conn) return "unchanged";
  try {
    const start = new Date(a.starts_at).toISOString();
    const end = new Date(a.ends_at).toISOString();
    const eventUrl = (id: string) =>
      conn.provider === "google"
        ? `https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(id)}`
        : `https://graph.microsoft.com/v1.0/me/events/${encodeURIComponent(id)}`;

    if (a.status === "booked" && !a.external_event_id) {
      const description = [`Booked through ${a.calendar_name}.`, keepUrl && `Join Zoom: ${keepUrl}`, a.contact_email && `Email: ${a.contact_email}`, a.contact_phone && `Phone: ${a.contact_phone}`, a.notes && `Notes: ${a.notes}`]
        .filter(Boolean)
        .join("\n");
      let id: string | undefined;
      let meet: string | null = null;
      if (conn.provider === "google") {
        const wantMeet = a.meeting_link === "google_meet";
        const res = await calendarApi(
          tx,
          conn,
          "POST",
          `https://www.googleapis.com/calendar/v3/calendars/primary/events${wantMeet ? "?conferenceDataVersion=1" : ""}`,
          {
            summary: eventTitle(a),
            description,
            location: keepUrl ?? a.location ?? undefined,
            start: { dateTime: start },
            end: { dateTime: end },
            ...(wantMeet ? { conferenceData: { createRequest: { requestId: a.id, conferenceSolutionKey: { type: "hangoutsMeet" } } } } : {}),
          },
          f,
        );
        if (!res.ok) throw new Error(`Google returned ${res.status}`);
        const event = (res.data ?? {}) as { id?: string; hangoutLink?: string; conferenceData?: { entryPoints?: { entryPointType?: string; uri?: string }[] } };
        id = event.id;
        meet = wantMeet ? meetLinkOf(event) : null;
      } else {
        const res = await calendarApi(
          tx,
          conn,
          "POST",
          "https://graph.microsoft.com/v1.0/me/events",
          {
            subject: eventTitle(a),
            body: { contentType: "text", content: description },
            start: { dateTime: start.replace("Z", ""), timeZone: "UTC" },
            end: { dateTime: end.replace("Z", ""), timeZone: "UTC" },
            ...(keepUrl ?? a.location ? { location: { displayName: keepUrl ?? a.location } } : {}),
          },
          f,
        );
        if (!res.ok) throw new Error(`Microsoft returned ${res.status}`);
        id = ((res.data ?? {}) as { id?: string }).id;
      }
      if (id) await tx.execute(sql`select app.set_appointment_sync(${a.id}::uuid, ${id}, ${conn.userId}::uuid, ${meet ?? keepUrl})`);
      await noteResult(tx, conn, null);
      return "created";
    }

    if (a.status === "booked" && a.external_event_id && opts.moved) {
      const res = await calendarApi(
        tx,
        conn,
        "PATCH",
        eventUrl(a.external_event_id),
        conn.provider === "google"
          ? { start: { dateTime: start }, end: { dateTime: end } }
          : { start: { dateTime: start.replace("Z", ""), timeZone: "UTC" }, end: { dateTime: end.replace("Z", ""), timeZone: "UTC" } },
        f,
      );
      if (res.status === 404 || res.status === 410) {
        // Deleted over there: add it again at the new time.
        await tx.execute(sql`select app.set_appointment_sync(${a.id}::uuid, ${null}, ${null}::uuid, ${keepUrl})`);
        return pushAppointment(tx, appointmentId, f);
      }
      if (!res.ok) throw new Error(`Calendar returned ${res.status}`);
      await noteResult(tx, conn, null);
      return "moved";
    }

    if (a.status === "cancelled" && a.external_event_id) {
      const res = await calendarApi(tx, conn, "DELETE", eventUrl(a.external_event_id), undefined, f);
      if (!res.ok && res.status !== 404 && res.status !== 410) throw new Error(`Calendar returned ${res.status}`);
      await tx.execute(sql`select app.set_appointment_sync(${a.id}::uuid, ${null}, ${null}::uuid, ${null})`);
      await noteResult(tx, conn, null);
      return "removed";
    }
    return "unchanged";
  } catch (error) {
    console.error("calendar push failed", error);
    await noteResult(tx, conn, errorText(error)).catch(() => {});
    return "unchanged";
  }
}

/** A meeting with guests, for `createGuestEvent`. */
export type GuestEvent = {
  title: string;
  description: string;
  start: Date;
  end: Date;
  timeZone: string;
  attendees: { email: string; name?: string }[];
  /** Ask Google for a Meet link. */
  meet: boolean;
  /** Same id, same conference request (Google's idempotency key for the Meet link). */
  requestId: string;
};
export type GuestEventResult =
  | { status: "sent"; eventId: string; meetUrl: string | null; link: string | null }
  | { status: "no_calendar" }
  | { status: "failed"; error: string };

/**
 * Makes a meeting in a person's own connected calendar with guests (docs/COMM-HUB.md "Meetings"): Google gets the
 * `attendees` with `sendUpdates=all`, so Google emails every guest the invite, and a Meet link when `meet` is asked
 * (`conferenceDataVersion=1`); Microsoft 365 gets the attendees too (it sends its own invites; no Meet link). Service
 * role, after the person's own checks; never throws (problems are noted on the connection and returned).
 */
export async function createGuestEvent(tx: UserTx, userId: string, ev: GuestEvent, f: typeof fetch = fetch): Promise<GuestEventResult> {
  const conn = await userConnection(tx, userId);
  if (!conn) return { status: "no_calendar" };
  const attendees = ev.attendees.filter((a) => /^[^@\s]+@[^@\s]+$/.test(a.email)).slice(0, 50);
  try {
    if (conn.provider === "google") {
      const url = `https://www.googleapis.com/calendar/v3/calendars/primary/events?sendUpdates=all${ev.meet ? "&conferenceDataVersion=1" : ""}`;
      const res = await calendarApi(
        tx,
        conn,
        "POST",
        url,
        {
          summary: ev.title,
          description: ev.description,
          start: { dateTime: ev.start.toISOString(), timeZone: ev.timeZone },
          end: { dateTime: ev.end.toISOString(), timeZone: ev.timeZone },
          attendees: attendees.map((a) => ({ email: a.email, ...(a.name ? { displayName: a.name } : {}) })),
          guestsCanSeeOtherGuests: true,
          ...(ev.meet ? { conferenceData: { createRequest: { requestId: ev.requestId, conferenceSolutionKey: { type: "hangoutsMeet" } } } } : {}),
        },
        f,
      );
      if (!res.ok) throw new Error(`Google returned ${res.status}`);
      const event = (res.data ?? {}) as { id?: string; htmlLink?: string; hangoutLink?: string; conferenceData?: { entryPoints?: { entryPointType?: string; uri?: string }[] } };
      if (!event.id) throw new Error("Google returned no event");
      await noteResult(tx, conn, null);
      return { status: "sent", eventId: event.id, meetUrl: ev.meet ? meetLinkOf(event) : null, link: event.htmlLink ?? null };
    }
    const res = await calendarApi(
      tx,
      conn,
      "POST",
      "https://graph.microsoft.com/v1.0/me/events",
      {
        subject: ev.title,
        body: { contentType: "text", content: ev.description },
        start: { dateTime: ev.start.toISOString().replace("Z", ""), timeZone: "UTC" },
        end: { dateTime: ev.end.toISOString().replace("Z", ""), timeZone: "UTC" },
        attendees: attendees.map((a) => ({ emailAddress: { address: a.email, ...(a.name ? { name: a.name } : {}) }, type: "required" })),
      },
      f,
    );
    if (!res.ok) throw new Error(`Microsoft returned ${res.status}`);
    const event = (res.data ?? {}) as { id?: string; webLink?: string };
    if (!event.id) throw new Error("Microsoft returned no event");
    await noteResult(tx, conn, null);
    return { status: "sent", eventId: event.id, meetUrl: null, link: event.webLink ?? null };
  } catch (error) {
    console.error("guest event failed", error);
    const text = errorText(error);
    await noteResult(tx, conn, text).catch(() => {});
    return { status: "failed", error: text };
  }
}

/** Which hosts of a calendar have connected their own calendar, and how (service role; no tokens returned). */
export async function hostCalendarStatus(tx: UserTx, calendarId: string): Promise<{ userId: string; provider: SyncProvider; connection: CalendarConnectionProvider }[]> {
  const rows = await hostConnections(tx, calendarId);
  const seen = new Set<string>();
  return rows.flatMap(({ conn }) => {
    if (!conn.userId || seen.has(conn.userId)) return [];
    seen.add(conn.userId);
    return [{ userId: conn.userId, provider: conn.provider, connection: connectionProvider(conn) }];
  });
}

const connectionProvider = (conn: Conn): CalendarConnectionProvider => (conn.via === "composio" ? "composio_google" : conn.provider === "google" ? "google_direct" : "microsoft");

// ── Two-way moves ───────────────────────────────────────────────────────────────────────

/** An external event's current time, or why it can't be read ("deleted", "all_day"). */
/**
 * Puts one address on (or takes it off) the guest list of an event made here, without Google writing to anyone
 * (`sendUpdates=none`); the other guests and their answers stay as they are. Google only, and only an event whose own Meet
 * link is `meetUrl`. For the meeting notetaker (docs/NOTETAKER.md "As a guest of the event"); throws when Google said no.
 */
export async function setQuietGuest(
  tx: UserTx,
  ev: { calendarId: string | null; ownerUserId: string | null; eventId: string; meetUrl: string },
  change: { add: string | null; remove: string | null },
  f: typeof fetch = fetch,
): Promise<"done" | "gone" | "not_google"> {
  const conn = ev.ownerUserId ? await userConnection(tx, ev.ownerUserId) : ev.calendarId ? await calendarConnection(tx, ev.calendarId) : null;
  if (conn?.provider !== "google") return "not_google";
  const url = `https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(ev.eventId)}`;
  const got = await calendarApi(tx, conn, "GET", url, undefined, f);
  if (got.status === 404 || got.status === 410) return "gone";
  if (!got.ok) throw new Error(`Google returned ${got.status}`);
  const event = (got.data ?? {}) as Parameters<typeof meetLinkOf>[0] & { status?: string; etag?: string; attendees?: { email?: string }[]; attendeesOmitted?: boolean };
  if (event.status === "cancelled") return "gone";
  if (change.add && !meetLinkOf(event)?.startsWith(ev.meetUrl)) return "gone";
  // The list is sent back whole: one that came shortened would drop people.
  if (event.attendeesOmitted) throw new Error("Google left guests out of its answer");
  const same = (a: { email?: string }, email: string | null) => !!email && a.email?.toLowerCase() === email.toLowerCase();
  const before = event.attendees ?? [];
  const after = before.filter((a) => !same(a, change.remove));
  if (change.add && !after.some((a) => same(a, change.add))) after.push({ email: change.add });
  if (after.length === before.length && after.every((a) => before.includes(a))) return "done";
  // If-Match: someone who changed the guests in between wins, and this is tried again.
  const put = await calendarApi(tx, conn, "PATCH", `${url}?sendUpdates=none`, { attendees: after }, f, event.etag ? { "If-Match": event.etag } : {});
  if (put.status === 404 || put.status === 410) return "gone";
  if (!put.ok) throw new Error(`Google returned ${put.status}`);
  return "done";
}

export type ExternalEventTime = { start: Date; end: Date } | "deleted" | "all_day";

async function readExternalEvent(tx: UserTx, conn: Conn, eventId: string, f: typeof fetch): Promise<ExternalEventTime> {
  if (conn.provider === "google") {
    const res = await calendarApi(tx, conn, "GET", `https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(eventId)}`, undefined, f);
    if (res.status === 404 || res.status === 410) return "deleted";
    if (!res.ok) throw new Error(`Google returned ${res.status}`);
    const e = (res.data ?? {}) as { status?: string; start?: { dateTime?: string; date?: string }; end?: { dateTime?: string; date?: string } };
    if (e.status === "cancelled") return "deleted";
    if (!e.start?.dateTime || !e.end?.dateTime) return "all_day";
    return { start: new Date(e.start.dateTime), end: new Date(e.end.dateTime) };
  }
  const res = await calendarApi(tx, conn, "GET", `https://graph.microsoft.com/v1.0/me/events/${encodeURIComponent(eventId)}?$select=start,end,isCancelled,isAllDay`, undefined, f, {
    Prefer: 'outlook.timezone="UTC"',
  });
  if (res.status === 404 || res.status === 410) return "deleted";
  if (!res.ok) throw new Error(`Microsoft returned ${res.status}`);
  const e = (res.data ?? {}) as { isCancelled?: boolean; isAllDay?: boolean; start?: { dateTime?: string }; end?: { dateTime?: string } };
  if (e.isCancelled) return "deleted";
  if (e.isAllDay || !e.start?.dateTime || !e.end?.dateTime) return "all_day";
  const utc = (s: string) => new Date(`${s.replace(/Z$/, "")}Z`);
  return { start: utc(e.start.dateTime), end: utc(e.end.dateTime) };
}

/**
 * Checks one synced booking's event and, when the host moved it in their own calendar, moves the
 * booking (a contact note records it; reminders restart, so the visitor gets the new time; a Zoom
 * meeting moves with it). A deleted or all-day event leaves the booking alone. Not for Google through Composio
 * (each check would be a metered Composio call). Never throws.
 */
export async function pullExternalMove(tx: UserTx, appointmentId: string, f: typeof fetch = fetch): Promise<"moved" | "unchanged" | "conflict" | "skipped"> {
  const [a] = await tx.execute<SyncAppt>(sql`select * from app.get_appointment_for_sync(${appointmentId})`);
  if (!a || a.status !== "booked" || !a.external_event_id) return "skipped";
  const conn = a.external_owner_user_id ? await userConnection(tx, a.external_owner_user_id) : await calendarConnection(tx, a.calendar_id);
  // Through Composio every check is a metered call (every 10 minutes per booking): not worth it; moves made here still sync.
  if (!conn || conn.via === "composio") return "skipped";
  try {
    const ev = await readExternalEvent(tx, conn, a.external_event_id, f);
    if (ev === "deleted" || ev === "all_day") return "skipped";
    const same = Math.abs(ev.start.getTime() - new Date(a.starts_at).getTime()) < 1000 && Math.abs(ev.end.getTime() - new Date(a.ends_at).getTime()) < 1000;
    if (same) return "unchanged";
    const [r] = await tx.execute<{ result: string }>(
      sql`select app.apply_external_move(${a.id}::uuid, ${ev.start.toISOString()}::timestamptz, ${ev.end.toISOString()}::timestamptz, ${conn.provider}) as result`,
    );
    if (r?.result === "taken") return "conflict";
    if (r?.result !== "ok") return "unchanged";
    // A Zoom meeting follows the new time (the calendar event already has it).
    if (a.meeting_provider === "zoom") await pushAppointment(tx, a.id, f, { moved: true });
    return "moved";
  } catch (error) {
    console.error("calendar move check failed", error);
    await noteResult(tx, conn, errorText(error)).catch(() => {});
    return "skipped";
  }
}

/** Runner: checks the next due synced bookings (each at most every 10 minutes) for moves made over there. */
export async function runExternalMoves(run: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>, opts: { limit?: number; deadline?: number; fetch?: typeof fetch } = {}) {
  const f = opts.fetch ?? fetch;
  const total = { checked: 0, moved: 0, conflicts: 0 };
  // Don't claim bookings this run has no time to check (a claim waits 10 minutes before the next).
  if (opts.deadline && Date.now() > opts.deadline - 5_000) return total;
  const ids = await run((tx) => tx.execute<{ id: string }>(sql`select id from app.appointments_external_due(${opts.limit ?? 25}::int) as id`));
  for (const { id } of ids) {
    if (opts.deadline && Date.now() > opts.deadline) break;
    const r = await run((tx) => pullExternalMove(tx, id, f)).catch((error) => (console.error("calendar move check failed", id, error), "skipped" as const));
    total.checked++;
    if (r === "moved") total.moved++;
    if (r === "conflict") total.conflicts++;
  }
  return total;
}
