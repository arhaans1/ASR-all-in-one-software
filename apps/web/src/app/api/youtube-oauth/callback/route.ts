import { canManage, connectYouTube, UserFacingError, verifyYouTubeState, youtubeConfigured } from "@asr/core";
import { NextResponse } from "next/server";
import { requestOrigin } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

export const dynamic = "force-dynamic";

/** Google sends the admin back here after they allow YouTube access. */
export async function GET(request: Request) {
  // Off unless YOUTUBE_OAUTH_ENABLED=true (docs/GOOGLE_OAUTH.md).
  if (!youtubeConfigured()) return new Response("Not found", { status: 404 });
  const url = new URL(request.url);
  const state = verifyYouTubeState(url.searchParams.get("state") ?? "");
  if (!state) return new Response("This link has expired. Please try connecting again.", { status: 400 });
  const origin = await requestOrigin();
  const back = (q: string) => NextResponse.redirect(`${origin}/s/${state.subAccountId}/webinars${state.webinarId ? `/${state.webinarId}` : ""}?youtube=${q}`);
  const ctx = await requireModule(state.subAccountId, "webinars");
  // The person finishing must be the admin who started.
  if (ctx.userId !== state.userId || !canManage(ctx.level)) return new Response("Not allowed", { status: 403 });
  const code = url.searchParams.get("code");
  if (!code) return back("cancelled");
  try {
    await asUser((tx) => connectYouTube(tx, { agencyId: ctx.agency.id, subAccountId: state.subAccountId, userId: ctx.userId }, code, `${origin}/api/youtube-oauth/callback`));
    return back("connected");
  } catch (error) {
    if (!(error instanceof UserFacingError)) console.error("youtube connect failed", error);
    return back(error instanceof UserFacingError && /channel/i.test(error.message) ? "nochannel" : "error");
  }
}
