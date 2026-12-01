import { canManage, signYouTubeState, youtubeAuthorizeUrl, youtubeConfigured } from "@asr/core";
import { NextResponse } from "next/server";
import { requestOrigin } from "@/lib/actions";
import { requireModule } from "@/lib/session";

export const dynamic = "force-dynamic";

/** Starts "Connect YouTube" for a client account (admins only). */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const subAccountId = url.searchParams.get("sub") ?? "";
  const webinarId = url.searchParams.get("webinar");
  if (!/^[0-9a-f-]{36}$/i.test(subAccountId) || (webinarId && !/^[0-9a-f-]{36}$/i.test(webinarId))) return new Response("Not found", { status: 404 });
  const ctx = await requireModule(subAccountId, "webinars");
  if (!canManage(ctx.level) || !youtubeConfigured()) return new Response("Not found", { status: 404 });
  const origin = await requestOrigin();
  const state = signYouTubeState({ subAccountId, userId: ctx.userId, webinarId });
  return NextResponse.redirect(youtubeAuthorizeUrl(`${origin}/api/youtube-oauth/callback`, state));
}
