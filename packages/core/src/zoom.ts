/**
 * Zoom links for bookings, through Composio (free tier) and its managed Zoom app: a person clicks
 * "Connect Zoom", approves on Zoom's screen (it names Composio), and comes back. They need no
 * Composio account. We never hold Zoom tokens; Composio does. Off until COMPOSIO_API_KEY is set
 * (optional COMPOSIO_ZOOM_AUTH_CONFIG_ID; otherwise the managed Zoom auth config is found or made).
 *
 * Each person is one Composio user ("asr-<user id>"). Meetings are made in the host's own Zoom
 * account; we keep the meeting id (as text) and the join link. The host's start link is fetched
 * fresh when the host clicks "Start", and only for the host.
 */
import { userMeetingConnections, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { UserFacingError } from "./errors";

type Fetch = typeof fetch;
const BASE = "https://backend.composio.dev";

export const zoomConfigured = (env: Record<string, string | undefined> = process.env) => !!env.COMPOSIO_API_KEY;
/** The id we give Composio for one of our users. */
export const composioUserId = (userId: string) => `asr-${userId}`;

/**
 * A Composio call that failed. `kind` says why, so the page can tell people something useful and logs name the fix:
 * "key" (COMPOSIO_API_KEY rejected: it must be a project API key from the Composio dashboard), "config" (the Zoom
 * auth config is missing or turned off), or "other".
 */
export class ComposioError extends Error {
  constructor(
    message: string,
    readonly status = 0,
    readonly kind: "key" | "config" | "other" = "other",
  ) {
    super(message);
  }
}

async function composio<T>(method: "GET" | "POST" | "DELETE", path: string, body: unknown, f: Fetch): Promise<T> {
  const key = process.env.COMPOSIO_API_KEY;
  if (!key) throw new UserFacingError("Zoom isn't switched on yet.");
  const res = await f(`${BASE}${path}`, {
    method,
    headers: { "x-api-key": key, "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    // not JSON
  }
  if (!res.ok) {
    const msg = (json as { error?: { message?: string }; message?: string } | null)?.error?.message ?? (json as { message?: string } | null)?.message ?? `HTTP ${res.status}`;
    const kind = res.status === 401 || res.status === 403 || /api key/i.test(String(msg)) ? "key" : /auth[_ ]?config/i.test(String(msg)) ? "config" : "other";
    throw new ComposioError(`Composio: ${String(msg).slice(0, 200)}`, res.status, kind);
  }
  return json as T;
}

let cachedAuthConfig: string | null = null;
/**
 * The Composio-managed Zoom auth config (from env, found, or created once). Only an ENABLED one is used: a turned-off
 * config makes every "Connect Zoom" fail.
 */
export async function zoomAuthConfigId(f: Fetch = fetch): Promise<string> {
  if (process.env.COMPOSIO_ZOOM_AUTH_CONFIG_ID) return process.env.COMPOSIO_ZOOM_AUTH_CONFIG_ID;
  if (cachedAuthConfig) return cachedAuthConfig;
  const list = await composio<{ items?: { id: string; status?: string; is_composio_managed?: boolean }[] }>("GET", "/api/v3.1/auth_configs?toolkit_slug=zoom&is_composio_managed=true", undefined, f);
  cachedAuthConfig =
    list.items?.find((c) => (c.status ?? "ENABLED").toUpperCase() === "ENABLED" && c.is_composio_managed !== false)?.id ??
    (await composio<{ auth_config: { id: string } }>("POST", "/api/v3.1/auth_configs", { toolkit: { slug: "zoom" }, auth_config: { type: "use_composio_managed_auth" } }, f)).auth_config.id;
  return cachedAuthConfig;
}
/** Why "Connect Zoom" failed, for the page's message: "setup" (fix on our side) or "retry". */
export function zoomFailureReason(error: unknown): "setup" | "retry" {
  return error instanceof ComposioError && (error.kind === "key" || error.kind === "config") ? "setup" : "retry";
}

export const resetZoomAuthConfigCache = () => {
  cachedAuthConfig = null;
};

// ── A person's own Zoom connection (their own row, through RLS) ───────────────────────────

export async function getMyZoomConnection(tx: UserTx, userId: string) {
  const [row] = await tx
    .select({ status: userMeetingConnections.status, lastError: userMeetingConnections.lastError, updatedAt: userMeetingConnections.updatedAt })
    .from(userMeetingConnections)
    .where(and(eq(userMeetingConnections.userId, userId), eq(userMeetingConnections.provider, "zoom")));
  return row ?? null;
}

/** Starts connecting: returns Zoom's approval page (via Composio); they come back to `callbackUrl`. */
export async function startZoomConnection(tx: UserTx, userId: string, callbackUrl: string, f: Fetch = fetch) {
  const link = await composio<{ redirect_url: string; connected_account_id: string }>(
    "POST",
    "/api/v3.1/connected_accounts/link",
    { auth_config_id: await zoomAuthConfigId(f), user_id: composioUserId(userId), callback_url: callbackUrl },
    f,
  );
  if (!link.redirect_url?.startsWith("https://")) throw new UserFacingError("Couldn't start connecting Zoom. Please try again.");
  const values = { externalAccountId: link.connected_account_id, externalUserId: composioUserId(userId), status: "pending", lastError: null };
  await tx
    .insert(userMeetingConnections)
    .values({ userId, provider: "zoom", ...values })
    .onConflictDoUpdate({ target: [userMeetingConnections.userId, userMeetingConnections.provider], set: values });
  return link.redirect_url;
}

/** After Zoom: confirms with Composio that this person's connection is active. */
export async function finishZoomConnection(tx: UserTx, userId: string, f: Fetch = fetch): Promise<"connected" | "pending" | "failed"> {
  const [row] = await tx
    .select({ accountId: userMeetingConnections.externalAccountId, status: userMeetingConnections.status })
    .from(userMeetingConnections)
    .where(and(eq(userMeetingConnections.userId, userId), eq(userMeetingConnections.provider, "zoom")));
  if (!row) return "failed";
  const acc = await composio<{ status: string; user_id: string }>("GET", `/api/v3.1/connected_accounts/${encodeURIComponent(row.accountId)}`, undefined, f);
  if (acc.user_id !== composioUserId(userId)) return "failed"; // never accept someone else's connection
  if (acc.status === "ACTIVE") {
    await tx
      .update(userMeetingConnections)
      .set({ status: "active", lastError: null })
      .where(and(eq(userMeetingConnections.userId, userId), eq(userMeetingConnections.provider, "zoom")));
    return "connected";
  }
  return acc.status === "INITIATED" || acc.status === "INITIALIZING" ? "pending" : "failed";
}

export async function disconnectMyZoom(tx: UserTx, userId: string, f: Fetch = fetch) {
  const [row] = await tx
    .select({ accountId: userMeetingConnections.externalAccountId })
    .from(userMeetingConnections)
    .where(and(eq(userMeetingConnections.userId, userId), eq(userMeetingConnections.provider, "zoom")));
  if (!row) return;
  await composio("DELETE", `/api/v3.1/connected_accounts/${encodeURIComponent(row.accountId)}`, undefined, f).catch((e) => console.error("zoom disconnect at Composio failed", e));
  await tx.delete(userMeetingConnections).where(and(eq(userMeetingConnections.userId, userId), eq(userMeetingConnections.provider, "zoom")));
}

// ── Server side (withService) ───────────────────────────────────────────────────────────

type ZoomConn = { id: string; external_account_id: string; external_user_id: string; status: string };

async function hostZoom(tx: UserTx, userId: string): Promise<ZoomConn | null> {
  const [row] = await tx.execute<ZoomConn>(sql`select * from app.get_user_meeting_connection(${userId}::uuid, 'zoom')`);
  return row && row.status === "active" ? row : null;
}

type ZoomMeeting = { id?: number | string; join_url?: string; start_url?: string };

async function runZoom(conn: ZoomConn, slug: string, args: Record<string, unknown>, f: Fetch): Promise<ZoomMeeting> {
  const res = await composio<{ data?: ZoomMeeting & { data?: ZoomMeeting; response_data?: ZoomMeeting }; successful: boolean; error: string | null }>(
    "POST",
    `/api/v3.1/tools/execute/${slug}`,
    { connected_account_id: conn.external_account_id, user_id: conn.external_user_id, arguments: args },
    f,
  );
  if (!res.successful) throw new ComposioError(`Zoom: ${(res.error ?? "failed").slice(0, 200)}`);
  return res.data?.data ?? res.data?.response_data ?? res.data ?? {};
}

const zoomTime = (d: string | Date) => new Date(d).toISOString().replace(/\.\d{3}Z$/, "Z");

export type ZoomSyncAppt = {
  id: string;
  status: string;
  starts_at: string | Date;
  ends_at: string | Date;
  calendar_name: string;
  contact_name: string | null;
  timezone: string;
  host_user_id: string | null;
  meeting_link: string;
  meeting_url: string | null;
  meeting_provider: string | null;
  meeting_external_id: string | null;
  meeting_host_user_id: string | null;
};

/**
 * Keeps the booking's Zoom meeting in step: makes it (calendar set to Zoom, host connected),
 * moves it when the booking moves, deletes it when cancelled. Returns the join link (or null).
 * Never throws; problems are noted on the host's connection.
 */
export async function syncZoomMeeting(tx: UserTx, a: ZoomSyncAppt, moved: boolean, f: Fetch = fetch): Promise<string | null> {
  if (!zoomConfigured()) return a.meeting_provider === "zoom" ? a.meeting_url : null;
  const minutes = Math.max(5, Math.round((new Date(a.ends_at).getTime() - new Date(a.starts_at).getTime()) / 60_000));
  let conn: ZoomConn | null = null;
  try {
    if (a.meeting_provider === "zoom" && a.meeting_external_id) {
      conn = a.meeting_host_user_id ? await hostZoom(tx, a.meeting_host_user_id) : null;
      if (a.status === "cancelled") {
        if (conn) await runZoom(conn, "ZOOM_DELETE_A_MEETING", { meeting_id: a.meeting_external_id }, f).catch((e) => console.error("zoom delete failed", e));
        await tx.execute(sql`select app.set_appointment_meeting(${a.id}::uuid, ${null}, ${null}, ${null}, ${null}::uuid)`);
        return null;
      }
      if (moved && a.status === "booked" && conn) {
        await runZoom(conn, "ZOOM_UPDATE_A_MEETING", { meeting_id: a.meeting_external_id, start_time: zoomTime(a.starts_at), duration: minutes, timezone: a.timezone }, f);
      }
      return a.meeting_url;
    }
    if (a.status !== "booked" || a.meeting_link !== "zoom" || !a.host_user_id) return null;
    conn = await hostZoom(tx, a.host_user_id);
    if (!conn) return null;
    const m = await runZoom(
      conn,
      "ZOOM_CREATE_A_MEETING",
      {
        type: 2,
        topic: `${a.calendar_name}${a.contact_name ? `: ${a.contact_name}` : ""}`.slice(0, 200),
        start_time: zoomTime(a.starts_at),
        duration: minutes,
        timezone: a.timezone,
        agenda: `Booked through ${a.calendar_name}.`,
      },
      f,
    );
    if (m.id === undefined || !m.join_url?.startsWith("https://")) throw new ComposioError("Zoom didn't return a meeting link");
    await tx.execute(sql`select app.set_appointment_meeting(${a.id}::uuid, 'zoom', ${String(m.id)}, ${m.join_url}, ${a.host_user_id}::uuid)`);
    return m.join_url;
  } catch (error) {
    console.error("zoom sync failed", error);
    if (conn) await tx.execute(sql`select app.set_meeting_connection_error(${conn.id}::uuid, ${(error as Error).message ?? "Zoom failed"})`).catch(() => {});
    return a.meeting_provider === "zoom" ? a.meeting_url : null;
  }
}

/** The host's start link, fetched fresh (it expires); only for the booking's Zoom host. */
export async function zoomStartUrl(tx: UserTx, appointmentId: string, viewerUserId: string, f: Fetch = fetch): Promise<string> {
  const [a] = await tx.execute<ZoomSyncAppt>(sql`select * from app.get_appointment_for_sync(${appointmentId}::uuid)`);
  if (!a || a.meeting_provider !== "zoom" || !a.meeting_external_id) throw new UserFacingError("This booking has no Zoom meeting.");
  if (a.meeting_host_user_id !== viewerUserId) throw new UserFacingError("Only the host can start this Zoom meeting.");
  const conn = await hostZoom(tx, viewerUserId);
  if (!conn) throw new UserFacingError("Connect your Zoom account again under Account → Your calendar.");
  try {
    const m = await runZoom(conn, "ZOOM_GET_A_MEETING", { meeting_id: a.meeting_external_id }, f);
    if (!m.start_url?.startsWith("https://")) throw new ComposioError("no start link");
    return m.start_url;
  } catch (error) {
    if (error instanceof UserFacingError) throw error;
    console.error("zoom start link failed", error);
    throw new UserFacingError("Couldn't get the Zoom start link. Open the meeting from your Zoom app instead.");
  }
}

/** Hosts of a calendar with Zoom connected (service role). */
export async function calendarZoomHosts(tx: UserTx, calendarId: string): Promise<string[]> {
  const rows = await tx.execute<{ user_id: string }>(sql`select * from app.calendar_zoom_hosts(${calendarId}::uuid)`).catch(() => []);
  return rows.map((r) => r.user_id);
}
