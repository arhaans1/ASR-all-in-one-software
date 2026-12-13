/**
 * YouTube: the app no longer asks Google for any YouTube permission (the YouTube scope was dropped, so Google's
 * verification covers Calendar sign-in only; docs/GOOGLE_OAUTH.md). A live webinar streams on the host's own YouTube
 * channel and the host pastes the stream's link (webinars.ts, setWebinarLiveLink); the watch page plays it.
 *
 * What's left here only cleans up a YouTube sign-in saved while "Connect YouTube" existed: Disconnect deletes it,
 * asks Google to revoke it, and clears the broadcast details it made.
 */
import { webinars, youtubeConnections, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { decryptSecret } from "./ai";
import { isPermissionDenied, UserFacingError } from "./errors";

type Fetch = typeof fetch;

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
