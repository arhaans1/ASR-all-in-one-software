import { calendarConnections, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { decryptSecret, encryptSecret } from "./ai";
import type { Busy } from "./availability";
import { isPermissionDenied, UserFacingError } from "./errors";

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

export type OAuthState = { calendarId: string; subAccountId: string; userId: string; exp: number; n: string };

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

// ── Server side (withService) ───────────────────────────────────────────────────────────

type Conn = { id: string; provider: SyncProvider; encrypted_refresh_token: string; encrypted_access_token: string | null; access_expires_at: string | Date | null };

async function connectionFor(tx: UserTx, calendarId: string): Promise<Conn | null> {
  const [row] = await tx.execute<Conn>(sql`select * from app.get_calendar_connection(${calendarId})`);
  return row ?? null;
}

async function noteResult(tx: UserTx, conn: Conn, error: string | null, access?: { token: string; expiresAt: Date }) {
  await tx.execute(
    sql`select app.save_calendar_tokens(${conn.id}, ${access ? encryptSecret(access.token) : null}, ${access?.expiresAt.toISOString() ?? null}::timestamptz, ${error})`,
  );
}

async function accessToken(tx: UserTx, conn: Conn, f: typeof fetch): Promise<string> {
  if (conn.encrypted_access_token && conn.access_expires_at && new Date(conn.access_expires_at).getTime() > Date.now() + 60_000) {
    return decryptSecret(conn.encrypted_access_token);
  }
  const app = oauthApp(conn.provider);
  if (!app) throw new Error("Calendar sync is switched off");
  const t = await tokenRequest(conn.provider, app, { refresh_token: decryptSecret(conn.encrypted_refresh_token), grant_type: "refresh_token" }, f);
  await noteResult(tx, conn, null, { token: t.accessToken, expiresAt: t.expiresAt });
  return t.accessToken;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);

/** Busy times in the connected calendar. Never throws: on failure the booking page still works. */
export async function externalBusy(tx: UserTx, calendarId: string, from: Date, to: Date, f: typeof fetch = fetch): Promise<Busy[]> {
  const conn = await connectionFor(tx, calendarId);
  if (!conn) return [];
  try {
    const token = await accessToken(tx, conn, f);
    let busy: Busy[];
    if (conn.provider === "google") {
      const res = await f("https://www.googleapis.com/calendar/v3/freeBusy", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ timeMin: from.toISOString(), timeMax: to.toISOString(), items: [{ id: "primary" }] }),
      });
      if (!res.ok) throw new Error(`Google returned ${res.status}`);
      const body = (await res.json()) as { calendars?: { primary?: { busy?: { start: string; end: string }[] } } };
      busy = (body.calendars?.primary?.busy ?? []).map((b) => ({ start: new Date(b.start), end: new Date(b.end) }));
    } else {
      const q = new URLSearchParams({ startDateTime: from.toISOString(), endDateTime: to.toISOString(), $select: "start,end,showAs,isCancelled", $top: "500" });
      const res = await f(`https://graph.microsoft.com/v1.0/me/calendarView?${q}`, { headers: { Authorization: `Bearer ${token}`, Prefer: 'outlook.timezone="UTC"' } });
      if (!res.ok) throw new Error(`Microsoft returned ${res.status}`);
      const body = (await res.json()) as { value?: { start: { dateTime: string }; end: { dateTime: string }; showAs?: string; isCancelled?: boolean }[] };
      busy = (body.value ?? [])
        .filter((e) => !e.isCancelled && e.showAs !== "free")
        .map((e) => ({ start: new Date(`${e.start.dateTime.replace(/Z$/, "")}Z`), end: new Date(`${e.end.dateTime.replace(/Z$/, "")}Z`) }));
    }
    return busy.filter((b) => !Number.isNaN(b.start.getTime()) && !Number.isNaN(b.end.getTime()));
  } catch (error) {
    console.error("calendar busy lookup failed", error);
    await noteResult(tx, conn, errorText(error)).catch(() => {});
    return [];
  }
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
};

/**
 * Brings the external calendar in line with one appointment: creates the event when it's booked
 * and removes it when it's cancelled (completed / no-show keep the event as a record).
 * Never throws; problems are shown on the calendar's settings page.
 */
export async function pushAppointment(tx: UserTx, appointmentId: string, f: typeof fetch = fetch, opts: { moved?: boolean } = {}): Promise<"created" | "moved" | "removed" | "unchanged"> {
  const [a] = await tx.execute<SyncAppt>(sql`select * from app.get_appointment_for_sync(${appointmentId})`);
  if (!a) return "unchanged";
  const conn = await connectionFor(tx, a.calendar_id);
  if (!conn) return "unchanged";
  try {
    const token = await accessToken(tx, conn, f);
    const auth = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
    if (a.status === "booked" && !a.external_event_id) {
      const who = a.contact_name ?? a.contact_email ?? a.contact_phone ?? "a visitor";
      const description = [`Booked through ${a.calendar_name}.`, a.contact_email && `Email: ${a.contact_email}`, a.contact_phone && `Phone: ${a.contact_phone}`, a.notes && `Notes: ${a.notes}`]
        .filter(Boolean)
        .join("\n");
      const start = new Date(a.starts_at).toISOString();
      const end = new Date(a.ends_at).toISOString();
      let id: string | undefined;
      if (conn.provider === "google") {
        const res = await f("https://www.googleapis.com/calendar/v3/calendars/primary/events", {
          method: "POST",
          headers: auth,
          body: JSON.stringify({ summary: `${a.calendar_name}: ${who}`, description, location: a.location ?? undefined, start: { dateTime: start }, end: { dateTime: end } }),
        });
        if (!res.ok) throw new Error(`Google returned ${res.status}`);
        id = ((await res.json()) as { id?: string }).id;
      } else {
        const res = await f("https://graph.microsoft.com/v1.0/me/events", {
          method: "POST",
          headers: auth,
          body: JSON.stringify({
            subject: `${a.calendar_name}: ${who}`,
            body: { contentType: "text", content: description },
            start: { dateTime: start.replace("Z", ""), timeZone: "UTC" },
            end: { dateTime: end.replace("Z", ""), timeZone: "UTC" },
            ...(a.location ? { location: { displayName: a.location } } : {}),
          }),
        });
        if (!res.ok) throw new Error(`Microsoft returned ${res.status}`);
        id = ((await res.json()) as { id?: string }).id;
      }
      if (id) await tx.execute(sql`select app.set_appointment_external_event(${a.id}, ${id})`);
      await noteResult(tx, conn, null);
      return "created";
    }
    if (a.status === "booked" && a.external_event_id && opts.moved) {
      const start = new Date(a.starts_at).toISOString();
      const end = new Date(a.ends_at).toISOString();
      const res =
        conn.provider === "google"
          ? await f(`https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(a.external_event_id)}`, {
              method: "PATCH",
              headers: auth,
              body: JSON.stringify({ start: { dateTime: start }, end: { dateTime: end } }),
            })
          : await f(`https://graph.microsoft.com/v1.0/me/events/${encodeURIComponent(a.external_event_id)}`, {
              method: "PATCH",
              headers: auth,
              body: JSON.stringify({ start: { dateTime: start.replace("Z", ""), timeZone: "UTC" }, end: { dateTime: end.replace("Z", ""), timeZone: "UTC" } }),
            });
      if (res.status === 404 || res.status === 410) {
        // Deleted over there: add it again at the new time.
        await tx.execute(sql`select app.set_appointment_external_event(${a.id}, ${null})`);
        return pushAppointment(tx, appointmentId, f);
      }
      if (!res.ok) throw new Error(`Calendar returned ${res.status}`);
      await noteResult(tx, conn, null);
      return "moved";
    }
    if (a.status === "cancelled" && a.external_event_id) {
      const url =
        conn.provider === "google"
          ? `https://www.googleapis.com/calendar/v3/calendars/primary/events/${encodeURIComponent(a.external_event_id)}`
          : `https://graph.microsoft.com/v1.0/me/events/${encodeURIComponent(a.external_event_id)}`;
      const res = await f(url, { method: "DELETE", headers: auth });
      if (!res.ok && res.status !== 404 && res.status !== 410) throw new Error(`Calendar returned ${res.status}`);
      await tx.execute(sql`select app.set_appointment_external_event(${a.id}, ${null})`);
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
