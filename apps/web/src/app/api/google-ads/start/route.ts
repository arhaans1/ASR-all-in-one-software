import { canConnectAgencyGoogleAds, canSeeAgencySection, clientGoogleAdsAccess, googleAdsAuthorizeUrl, googleAdsEnabled, MANAGED_GOOGLE_ADS_DENIED, signGoogleAdsState } from "@asr/core";
import { NextResponse } from "next/server";
import { requestOrigin } from "@/lib/actions";
import { asUser, requireAgency, requireModule } from "@/lib/session";

export const dynamic = "force-dynamic";

/**
 * Starts Google sign-in for Google Ads (docs/GOOGLE_ADS.md): the agency's manager (MCC) account (`?agency=<agency>`), or
 * a client account's own Google Ads (`?sub=<client account>`). Scope: adwords + openid email, offline access.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const subAccountId = url.searchParams.get("sub") ?? "";
  const agencyId = url.searchParams.get("agency") ?? "";
  if (!googleAdsEnabled()) return new Response("Not found", { status: 404 });
  const callback = `${await requestOrigin()}/api/google-ads/callback`;
  if (agencyId) {
    if (!/^[0-9a-f-]{36}$/i.test(agencyId)) return new Response("Not found", { status: 404 });
    const ctx = await requireAgency(agencyId);
    if (!canSeeAgencySection(ctx, "google_ads") || !canConnectAgencyGoogleAds(ctx)) return new Response("Not allowed", { status: 403 });
    return NextResponse.redirect(googleAdsAuthorizeUrl(callback, signGoogleAdsState({ agencyId, userId: ctx.userId })));
  }
  if (!/^[0-9a-f-]{36}$/i.test(subAccountId)) return new Response("Not found", { status: 404 });
  const ctx = await requireModule(subAccountId, "google_ads");
  if (ctx.level !== "platform_admin" && !ctx.permissions.includes("google_ads.manage")) return new Response("Not allowed", { status: 403 });
  // An account the agency manages: only the agency links its Google Ads (as with Meta Ads).
  const access = await asUser((tx) => clientGoogleAdsAccess(tx, subAccountId));
  if (!access.allowed) {
    const msg = access.managed ? MANAGED_GOOGLE_ADS_DENIED : "Only admins can connect Google Ads for this account.";
    return NextResponse.redirect(`${await requestOrigin()}/s/${subAccountId}/google-ads?tab=settings&connect=error&msg=${encodeURIComponent(msg)}`);
  }
  return NextResponse.redirect(googleAdsAuthorizeUrl(callback, signGoogleAdsState({ subAccountId, userId: ctx.userId })));
}
