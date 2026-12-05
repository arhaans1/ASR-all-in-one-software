import { exchangeMetaAdsCode, saveMetaAdsLogin, UserFacingError, verifyMetaAdsState } from "@asr/core";
import { NextResponse } from "next/server";
import { requestOrigin } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

export const dynamic = "force-dynamic";

/** Facebook sends the person back here. The token is encrypted when saved and never logged. Needs the session. */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const state = verifyMetaAdsState(url.searchParams.get("state") ?? "");
  if (!state) return new Response("This link has expired. Please try connecting again.", { status: 400 });
  const origin = await requestOrigin();
  const back = (q: string) => NextResponse.redirect(`${origin}/s/${state.subAccountId}/meta-ads?tab=settings&${q}`);
  const ctx = await requireModule(state.subAccountId, "meta_ads");
  // The person finishing must be the one who started, and still allowed to connect Meta.
  if (ctx.userId !== state.userId || (ctx.level !== "platform_admin" && !ctx.permissions.includes("meta_ads.manage"))) return new Response("Not allowed", { status: 403 });
  const code = url.searchParams.get("code");
  if (!code) return back("connect=cancelled");
  try {
    const grant = await exchangeMetaAdsCode(code, `${origin}/api/meta-ads/callback`);
    const n = await asUser((tx) => saveMetaAdsLogin(tx, { agencyId: ctx.agency.id, subAccountId: state.subAccountId, userId: ctx.userId }, grant));
    return back(`connect=ok&accounts=${n}`);
  } catch (error) {
    if (error instanceof UserFacingError) return back(`connect=error&msg=${encodeURIComponent(error.message.slice(0, 200))}`);
    console.error("meta-ads: connect failed", error instanceof Error ? error.message.replace(/access_token=[^&\s]+/g, "access_token=…").slice(0, 300) : "error");
    return back("connect=error");
  }
}
