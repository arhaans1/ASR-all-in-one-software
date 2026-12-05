import { metaAdsAuthorizeUrl, metaAdsLoginEnabled, signMetaAdsState } from "@asr/core";
import { NextResponse } from "next/server";
import { requestOrigin } from "@/lib/actions";
import { requireModule } from "@/lib/session";

export const dynamic = "force-dynamic";

/** Starts Facebook Login for Business for Meta Ads: the person connects their own ad account, Page and Instagram. */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const subAccountId = url.searchParams.get("sub") ?? "";
  // "Refresh accounts": re-open the picker so newly added ad accounts, Pages and Instagram accounts can be ticked.
  const refresh = url.searchParams.get("refresh") === "1";
  if (!/^[0-9a-f-]{36}$/i.test(subAccountId) || !metaAdsLoginEnabled()) return new Response("Not found", { status: 404 });
  const ctx = await requireModule(subAccountId, "meta_ads");
  if (ctx.level !== "platform_admin" && !ctx.permissions.includes("meta_ads.manage")) return new Response("Not allowed", { status: 403 });
  const state = signMetaAdsState({ subAccountId, userId: ctx.userId });
  return NextResponse.redirect(metaAdsAuthorizeUrl(`${await requestOrigin()}/api/meta-ads/callback`, state, process.env, { refresh }));
}
