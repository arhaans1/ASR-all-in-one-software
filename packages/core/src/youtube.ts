/**
 * "Connect YouTube" for live webinars. The coach signs in with Google once (YouTube Data API v3,
 * scope youtube.force-ssl, free: 10,000 quota units a day per Google Cloud project). The app then
 * creates an unlisted, embeddable, ultra-low-latency live broadcast and stream, binds them, fills in
 * the webinar's stream link and shows the RTMP address and stream key for OBS / StreamYard. The
 * host console can switch the broadcast to live and complete.
 *
 * Uses the same Google OAuth client as calendar sync (GOOGLE_OAUTH_CLIENT_ID / _SECRET). Register
 * https://<app>/api/youtube-oauth/callback as a redirect URI and enable "YouTube Data API v3".
 */
import { webinars, youtubeConnections, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { decryptSecret, encryptSecret } from "./ai";
import { oauthApp } from "./calendar-sync";
import { isPermissionDenied, UserFacingError } from "./errors";

const AUTHORIZE = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN = "https://oauth2.googleapis.com/token";
const API = "https://www.googleapis.com/youtube/v3";
export const YOUTUBE_SCOPE = "https://www.googleapis.com/auth/youtube.force-ssl";
type Fetch = typeof fetch;

/**
 * "Connect YouTube" is off unless YOUTUBE_OAUTH_ENABLED=true and the Google keys are set. The
 * youtube.force-ssl scope is left out of the current Google verification (docs/GOOGLE_OAUTH.md), so
 * without the flag the app never asks for it: the button is hidden, the OAuth routes 404 and webinars
 * use a pasted stream link.
 */
export const youtubeOAuthEnabled = () => process.env.YOUTUBE_OAUTH_ENABLED === "true";
export const youtubeConfigured = () => youtubeOAuthEnabled() && oauthApp("google") !== null;

// ── OAuth (signed state so a callback can't be forged or replayed) ──────────────────────

export type YouTubeState = { subAccountId: string; userId: string; webinarId: string | null; exp: number; n: string };

function stateKey() {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw) throw new Error("APP_ENCRYPTION_KEY is not set");
  return createHmac("sha256", Buffer.from(raw, "base64")).update("youtube-oauth-state").digest();
}

export function signYouTubeState(s: Omit<YouTubeState, "exp" | "n">, now = Date.now()) {
  const body = Buffer.from(JSON.stringify({ ...s, exp: now + 10 * 60_000, n: randomBytes(8).toString("hex") })).toString("base64url");
  return `${body}.${createHmac("sha256", stateKey()).update(body).digest("base64url")}`;
}

export function verifyYouTubeState(state: string, now = Date.now()): YouTubeState | null {
  const [body, sig] = state.split(".");
  if (!body || !sig) return null;
  const expected = createHmac("sha256", stateKey()).update(body).digest("base64url");
  if (sig.length !== expected.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const s = JSON.parse(Buffer.from(body, "base64url").toString()) as YouTubeState;
    return s.exp > now ? s : null;
  } catch {
    return null;
  }
}

export function youtubeAuthorizeUrl(redirectUri: string, state: string) {
  if (!youtubeOAuthEnabled()) throw new UserFacingError("Connecting YouTube isn't switched on. Paste a stream link in Video link instead.");
  const app = oauthApp("google");
  if (!app) throw new UserFacingError("Connecting YouTube isn't switched on yet (the Google sign-in keys aren't set).");
  const p = new URLSearchParams({ client_id: app.clientId, redirect_uri: redirectUri, response_type: "code", scope: YOUTUBE_SCOPE, state, access_type: "offline", prompt: "consent", include_granted_scopes: "true" });
  return `${AUTHORIZE}?${p}`;
}

async function tokenRequest(params: Record<string, string>, f: Fetch) {
  const app = oauthApp("google");
  if (!app) throw new UserFacingError("Connecting YouTube isn't switched on.");
  const res = await f(TOKEN, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_id: app.clientId, client_secret: app.clientSecret, ...params }) });
  const body = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; error?: string; error_description?: string };
  if (!res.ok || !body.access_token) throw new UserFacingError(`Couldn't connect to YouTube: ${body.error_description ?? body.error ?? res.status}`);
  return { accessToken: body.access_token, refreshToken: body.refresh_token ?? null, expiresAt: new Date(Date.now() + (body.expires_in ?? 3600) * 1000) };
}

/** YouTube API errors in plain words. */
function apiError(status: number, body: { error?: { message?: string; errors?: { reason?: string }[] } }) {
  const reason = body.error?.errors?.[0]?.reason ?? "";
  if (reason === "liveStreamingNotEnabled" || reason === "insufficientLivePermissions")
    return new UserFacingError("Live streaming isn't turned on for this YouTube channel yet. Turn it on at youtube.com/features (it can take up to 24 hours the first time), then try again.");
  if (reason === "quotaExceeded" || reason === "rateLimitExceeded") return new UserFacingError("YouTube's daily limit for this app is used up. Try again tomorrow, or paste a stream link by hand.");
  if (reason === "redundantTransition") return null;
  if (reason === "invalidTransition" || reason === "errorStreamInactive") return new UserFacingError("YouTube isn't receiving your stream yet. Start streaming from OBS / StreamYard first.");
  if (status === 401) return new UserFacingError("YouTube access expired. Connect YouTube again.");
  return new UserFacingError(`YouTube: ${body.error?.message ?? `error ${status}`}`);
}

async function call<T>(f: Fetch, token: string, method: string, path: string, params: Record<string, string>, body?: unknown): Promise<T | null> {
  const res = await f(`${API}/${path}?${new URLSearchParams(params)}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = (await res.json().catch(() => ({}))) as T & { error?: { message?: string; errors?: { reason?: string }[] } };
  if (!res.ok) {
    const e = apiError(res.status, json);
    if (e) throw e;
    return null;
  }
  return json;
}

/** Finishes "Connect YouTube": exchanges the code, reads the channel, saves the tokens encrypted. */
export async function connectYouTube(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, code: string, redirectUri: string, f: Fetch = fetch) {
  const t = await tokenRequest({ code, redirect_uri: redirectUri, grant_type: "authorization_code" }, f);
  if (!t.refreshToken) throw new UserFacingError("YouTube didn't grant offline access. Please try connecting again.");
  const ch = await call<{ items?: { id: string; snippet?: { title?: string } }[] }>(f, t.accessToken, "GET", "channels", { part: "snippet", mine: "true" });
  const channel = ch?.items?.[0];
  if (!channel) throw new UserFacingError("That Google account has no YouTube channel. Create one at youtube.com first.");
  const values = {
    channelId: channel.id,
    channelTitle: (channel.snippet?.title ?? "YouTube channel").slice(0, 200),
    encryptedRefreshToken: encryptSecret(t.refreshToken),
    encryptedAccessToken: encryptSecret(t.accessToken),
    accessExpiresAt: t.expiresAt,
    lastError: null,
    connectedBy: scope.userId,
  };
  try {
    await tx.insert(youtubeConnections).values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, ...values }).onConflictDoUpdate({ target: youtubeConnections.subAccountId, set: values });
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only admins can connect YouTube.");
    throw error;
  }
  return values.channelTitle;
}

export async function youtubeConnection(tx: UserTx, subAccountId: string) {
  const [row] = await tx.select({ channelTitle: youtubeConnections.channelTitle, channelId: youtubeConnections.channelId, lastError: youtubeConnections.lastError, createdAt: youtubeConnections.createdAt }).from(youtubeConnections).where(eq(youtubeConnections.subAccountId, subAccountId));
  return row ?? null;
}

/**
 * Disconnects YouTube and deletes what came from the YouTube API (privacy policy: straight away, and
 * never kept more than 7 days): Google is asked to revoke the sign-in (best effort), the saved tokens
 * are deleted, and every webinar's stored broadcast (ids, ingest address, encrypted stream key) is
 * cleared, with its Video link when that was the broadcast's link. The database does the same when a
 * connection row goes or the account is deleted (migration 0464), so nothing depends on this path alone.
 */
export async function disconnectYouTube(tx: UserTx, subAccountId: string, f: Fetch = fetch) {
  const denied = (e: unknown) => {
    if (isPermissionDenied(e)) throw new UserFacingError("Only admins can disconnect YouTube.");
    throw e;
  };
  let token: string | null = null;
  try {
    const rows = await tx.execute<{ encrypted_refresh_token: string }>(sql`select encrypted_refresh_token from app.get_youtube_connection(${subAccountId}::uuid)`);
    token = rows[0] ? decryptSecret(rows[0].encrypted_refresh_token) : null;
  } catch (e) {
    denied(e);
  }
  await tx
    .update(webinars)
    .set({ youtube: null, videoUrl: sql`case when ${webinars.videoUrl} = ${webinars.youtube} ->> 'watchUrl' then null else ${webinars.videoUrl} end` })
    .where(and(eq(webinars.subAccountId, subAccountId), sql`${webinars.youtube} is not null`))
    .catch(denied);
  await tx.delete(youtubeConnections).where(eq(youtubeConnections.subAccountId, subAccountId)).catch(denied);
  if (token) await revokeGoogleToken(token, f);
}

/** Asks Google to revoke a refresh token (which also ends its access tokens). Never throws. */
async function revokeGoogleToken(token: string, f: Fetch) {
  try {
    await f("https://oauth2.googleapis.com/revoke", { method: "POST", body: new URLSearchParams({ token }), signal: AbortSignal.timeout(5000) });
  } catch {
    // The tokens are deleted on our side either way; the person can also remove access in their Google account.
  }
}

/** A fresh access token (refreshed and saved when needed). Admins only (the function checks). */
async function accessToken(tx: UserTx, subAccountId: string, f: Fetch): Promise<string> {
  let rows: { id: string; encrypted_refresh_token: string; encrypted_access_token: string | null; access_expires_at: string | Date | null }[];
  try {
    rows = await tx.execute(sql`select * from app.get_youtube_connection(${subAccountId}::uuid)`);
  } catch (error) {
    if ((error as { cause?: { code?: string } }).cause?.code === "42501") throw new UserFacingError("Only admins can run YouTube live streams.");
    throw error;
  }
  const c = rows[0];
  if (!c) throw new UserFacingError("Connect YouTube first.");
  if (c.encrypted_access_token && c.access_expires_at && new Date(c.access_expires_at).getTime() > Date.now() + 60_000) return decryptSecret(c.encrypted_access_token);
  try {
    const t = await tokenRequest({ refresh_token: decryptSecret(c.encrypted_refresh_token), grant_type: "refresh_token" }, f);
    await tx.update(youtubeConnections).set({ encryptedAccessToken: encryptSecret(t.accessToken), accessExpiresAt: t.expiresAt, lastError: null }).where(eq(youtubeConnections.id, c.id));
    return t.accessToken;
  } catch (error) {
    await tx.update(youtubeConnections).set({ lastError: (error instanceof Error ? error.message : String(error)).slice(0, 300) }).where(eq(youtubeConnections.id, c.id));
    throw new UserFacingError("YouTube access was revoked or expired. Connect YouTube again.");
  }
}

// ── Live streams ────────────────────────────────────────────────────────────────────────

export type YouTubeLive = { broadcastId: string; streamId: string; watchUrl: string; ingestionAddress: string; rtmpsAddress: string | null; encryptedStreamKey: string; createdAt: string };

export function parseYouTubeLive(raw: unknown): YouTubeLive | null {
  const r = raw as Partial<YouTubeLive> | null;
  return r && typeof r.broadcastId === "string" && typeof r.streamId === "string" && typeof r.encryptedStreamKey === "string" ? (r as YouTubeLive) : null;
}

/**
 * Creates the webinar's YouTube live stream: an unlisted, embeddable broadcast (ultra-low latency,
 * DVR, recorded for the replay, no auto start/stop, no monitor step) bound to a new RTMP stream.
 * Fills in the webinar's stream link. Returns the details to show (RTMP address and key).
 */
export async function createYouTubeLive(tx: UserTx, subAccountId: string, webinarId: string, f: Fetch = fetch) {
  const [w] = await tx.select().from(webinars).where(and(eq(webinars.subAccountId, subAccountId), eq(webinars.id, webinarId)));
  if (!w) throw new UserFacingError("Webinar not found.");
  if (w.kind !== "live") throw new UserFacingError("Switch the webinar to Live first.");
  const token = await accessToken(tx, subAccountId, f);
  const start = (w.startsAt && w.startsAt.getTime() > Date.now() ? w.startsAt : new Date(Date.now() + 10 * 60_000)).toISOString();
  const broadcast = await call<{ id: string }>(f, token, "POST", "liveBroadcasts", { part: "snippet,status,contentDetails" }, {
    snippet: { title: w.title.slice(0, 100), scheduledStartTime: start },
    status: { privacyStatus: "unlisted", selfDeclaredMadeForKids: false },
    contentDetails: { enableAutoStart: false, enableAutoStop: false, latencyPreference: "ultraLow", enableDvr: true, recordFromStart: true, enableEmbed: true, monitorStream: { enableMonitorStream: false } },
  });
  const stream = await call<{ id: string; cdn?: { ingestionInfo?: { ingestionAddress?: string; rtmpsIngestionAddress?: string; streamName?: string } } }>(f, token, "POST", "liveStreams", { part: "snippet,cdn,contentDetails,status" }, {
    snippet: { title: `${w.title.slice(0, 80)} (stream)` },
    cdn: { ingestionType: "rtmp", resolution: "variable", frameRate: "variable" },
    contentDetails: { isReusable: false },
  });
  if (!broadcast?.id || !stream?.id || !stream.cdn?.ingestionInfo?.streamName) throw new UserFacingError("YouTube didn't create the live stream. Please try again.");
  await call(f, token, "POST", "liveBroadcasts/bind", { id: broadcast.id, part: "id,contentDetails", streamId: stream.id });
  const live: YouTubeLive = {
    broadcastId: broadcast.id,
    streamId: stream.id,
    watchUrl: `https://www.youtube.com/watch?v=${broadcast.id}`,
    ingestionAddress: stream.cdn.ingestionInfo.ingestionAddress ?? "rtmp://a.rtmp.youtube.com/live2",
    rtmpsAddress: stream.cdn.ingestionInfo.rtmpsIngestionAddress ?? null,
    encryptedStreamKey: encryptSecret(stream.cdn.ingestionInfo.streamName),
    createdAt: new Date().toISOString(),
  };
  await tx
    .update(webinars)
    .set({ youtube: live as unknown as Record<string, unknown>, videoUrl: live.watchUrl })
    .where(eq(webinars.id, webinarId))
    .catch((e) => {
      if (isPermissionDenied(e)) throw new UserFacingError("Only admins can set up the live stream.");
      throw e;
    });
  return { ...youtubeLiveDetails(live), streamKey: decryptSecret(live.encryptedStreamKey) };
}

/** What to show the host (stream key included; admins only on the pages that call this). */
export function youtubeLiveDetails(live: YouTubeLive) {
  return { watchUrl: live.watchUrl, studioUrl: `https://studio.youtube.com/video/${live.broadcastId}/livestreaming`, ingestionAddress: live.ingestionAddress, rtmpsAddress: live.rtmpsAddress, streamKey: decryptSecret(live.encryptedStreamKey) };
}

/** Is YouTube receiving the encoder's stream? ("active" / "inactive" / "ready", and its health). */
export async function youtubeStreamStatus(tx: UserTx, subAccountId: string, live: YouTubeLive, f: Fetch = fetch) {
  const token = await accessToken(tx, subAccountId, f);
  const s = await call<{ items?: { status?: { streamStatus?: string; healthStatus?: { status?: string } } }[] }>(f, token, "GET", "liveStreams", { part: "status", id: live.streamId });
  const st = s?.items?.[0]?.status;
  return { stream: st?.streamStatus ?? "unknown", health: st?.healthStatus?.status ?? null };
}

/** Switches the broadcast to live or complete (no-op if it's already there). */
export async function transitionYouTubeLive(tx: UserTx, subAccountId: string, live: YouTubeLive, to: "live" | "complete", f: Fetch = fetch) {
  const token = await accessToken(tx, subAccountId, f);
  await call(f, token, "POST", "liveBroadcasts/transition", { broadcastStatus: to, id: live.broadcastId, part: "status" });
}
