import { canConnectAgencyMeta, canSeeAgencySection, metaAdsAuthorizeUrl, metaAdsLoginEnabled, signMetaAdsState } from "@asr/core";
import { NextResponse } from "next/server";
import { requestOrigin } from "@/lib/actions";
import { requireAgency, requireModule } from "@/lib/session";

export const dynamic = "force-dynamic";

/**
 * Starts Facebook Login for Business for Meta Ads: the person connects their own ad account, Page and Instagram
 * (`?sub=<client account>`), or the agency's own Meta connection (`?agency=<agency>`, docs/META_ADS.md "Agency view").
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const subAccountId = url.searchParams.get("sub") ?? "";
  const agencyId = url.searchParams.get("agency") ?? "";
  // "Refresh accounts": re-open the picker so newly added ad accounts, Pages and Instagram accounts can be ticked.
  const refresh = url.searchParams.get("refresh") === "1";
  if (!metaAdsLoginEnabled()) return new Response("Not found", { status: 404 });
  const callback = `${await requestOrigin()}/api/meta-ads/callback`;
  if (agencyId) {
    if (!/^[0-9a-f-]{36}$/i.test(agencyId)) return new Response("Not found", { status: 404 });
    const ctx = await requireAgency(agencyId);
    if (!canSeeAgencySection(ctx, "meta_ads") || !canConnectAgencyMeta(ctx)) return new Response("Not allowed", { status: 403 });
    return NextResponse.redirect(metaAdsAuthorizeUrl(callback, signMetaAdsState({ agencyId, userId: ctx.userId }), process.env, { refresh }));
  }
  if (!/^[0-9a-f-]{36}$/i.test(subAccountId)) return new Response("Not found", { status: 404 });
  const ctx = await requireModule(subAccountId, "meta_ads");
  if (ctx.level !== "platform_admin" && !ctx.permissions.includes("meta_ads.manage")) return new Response("Not allowed", { status: 403 });
  const state = signMetaAdsState({ subAccountId, userId: ctx.userId });
  return NextResponse.redirect(metaAdsAuthorizeUrl(callback, state, process.env, { refresh }));
}
