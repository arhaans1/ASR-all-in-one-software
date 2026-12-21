import {
  assertClientGoogleAds,
  canConnectAgencyGoogleAds,
  canSeeAgencySection,
  exchangeGoogleAdsCode,
  GoogleAdsError,
  saveAgencyGoogleAdsLogin,
  saveClientGoogleAdsLogin,
  UserFacingError,
  verifyGoogleAdsState,
  type GoogleAdsGrant,
} from "@asr/core";
import { NextResponse } from "next/server";
import { requestOrigin } from "@/lib/actions";
import { asUser, requireAgency, requireModule } from "@/lib/session";

export const dynamic = "force-dynamic";

/**
 * Google sends the person back here, for the agency's manager account or a client account's own Google Ads (the
 * signed state says which). The refresh token is encrypted when saved and never logged or shown. Needs the session.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const state = verifyGoogleAdsState(url.searchParams.get("state") ?? "");
  if (!state) return new Response("This link has expired. Please try connecting again.", { status: 400 });
  const origin = await requestOrigin();
  let back: (q: string) => NextResponse;
  let save: (grant: GoogleAdsGrant) => Promise<number>;
  if (state.agencyId) {
    const agencyId = state.agencyId;
    back = (q) => NextResponse.redirect(`${origin}/agency/${agencyId}/google-ads?${q}`);
    const ctx = await requireAgency(agencyId);
    // The person finishing must be the one who started, and still allowed to connect the agency's Google Ads.
    if (ctx.userId !== state.userId || !canSeeAgencySection(ctx, "google_ads") || !canConnectAgencyGoogleAds(ctx)) return new Response("Not allowed", { status: 403 });
    save = (grant) => asUser((tx) => saveAgencyGoogleAdsLogin(tx, { agencyId, userId: ctx.userId }, grant)).then((managers) => managers.length);
  } else {
    const subAccountId = state.subAccountId!;
    back = (q) => NextResponse.redirect(`${origin}/s/${subAccountId}/google-ads?tab=settings&${q}`);
    const ctx = await requireModule(subAccountId, "google_ads");
    if (ctx.userId !== state.userId || (ctx.level !== "platform_admin" && !ctx.permissions.includes("google_ads.manage"))) return new Response("Not allowed", { status: 403 });
    // On an account the agency manages, only the agency's Google Ads people may connect it (also RLS).
    save = (grant) =>
      asUser(async (tx) => {
        await assertClientGoogleAds(tx, subAccountId);
        return saveClientGoogleAdsLogin(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, grant);
      });
  }
  const code = url.searchParams.get("code");
  if (!code) return back("connect=cancelled");
  try {
    const grant = await exchangeGoogleAdsCode(code, `${origin}/api/google-ads/callback`);
    const n = await save(grant);
    return back(`connect=ok&accounts=${n}`);
  } catch (error) {
    if (error instanceof UserFacingError || error instanceof GoogleAdsError) return back(`connect=error&msg=${encodeURIComponent(error.message.slice(0, 200))}`);
    console.error("google-ads: connect failed", error instanceof Error ? error.message.replace(/(refresh_token|access_token|code)=[^&\s]+/g, "$1=…").slice(0, 300) : "error");
    return back("connect=error");
  }
}
