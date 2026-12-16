import { assertClientMeta, canConnectAgencyMeta, canSeeAgencySection, exchangeMetaAdsCode, saveAgencyMetaLogin, saveMetaAdsLogin, UserFacingError, verifyMetaAdsState, type MetaAdsGrant } from "@asr/core";
import { NextResponse } from "next/server";
import { requestOrigin } from "@/lib/actions";
import { asUser, requireAgency, requireModule } from "@/lib/session";

export const dynamic = "force-dynamic";

/**
 * Facebook sends the person back here, for a client account's own connection or the agency's (the signed state says
 * which). The token is encrypted when saved and never logged. Needs the session.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const state = verifyMetaAdsState(url.searchParams.get("state") ?? "");
  if (!state) return new Response("This link has expired. Please try connecting again.", { status: 400 });
  const origin = await requestOrigin();
  let back: (q: string) => NextResponse;
  let save: (grant: MetaAdsGrant) => Promise<number>;
  if (state.agencyId) {
    const agencyId = state.agencyId;
    back = (q) => NextResponse.redirect(`${origin}/agency/${agencyId}/meta-ads?${q}`);
    const ctx = await requireAgency(agencyId);
    // The person finishing must be the one who started, and still allowed to connect the agency's Meta.
    if (ctx.userId !== state.userId || !canSeeAgencySection(ctx, "meta_ads") || !canConnectAgencyMeta(ctx)) return new Response("Not allowed", { status: 403 });
    save = (grant) => asUser((tx) => saveAgencyMetaLogin(tx, { agencyId, userId: ctx.userId }, grant));
  } else {
    const subAccountId = state.subAccountId!;
    back = (q) => NextResponse.redirect(`${origin}/s/${subAccountId}/meta-ads?tab=settings&${q}`);
    const ctx = await requireModule(subAccountId, "meta_ads");
    // The person finishing must be the one who started, and still allowed to connect Meta.
    if (ctx.userId !== state.userId || (ctx.level !== "platform_admin" && !ctx.permissions.includes("meta_ads.manage"))) return new Response("Not allowed", { status: 403 });
    // On an account the agency manages, only the agency's Meta people may connect it (also RLS: app.can_client_meta).
    save = (grant) =>
      asUser(async (tx) => {
        await assertClientMeta(tx, subAccountId);
        return saveMetaAdsLogin(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, grant);
      });
  }
  const code = url.searchParams.get("code");
  if (!code) return back("connect=cancelled");
  try {
    const grant = await exchangeMetaAdsCode(code, `${origin}/api/meta-ads/callback`);
    const n = await save(grant);
    return back(`connect=ok&accounts=${n}`);
  } catch (error) {
    if (error instanceof UserFacingError) return back(`connect=error&msg=${encodeURIComponent(error.message.slice(0, 200))}`);
    console.error("meta-ads: connect failed", error instanceof Error ? error.message.replace(/access_token=[^&\s]+/g, "access_token=…").slice(0, 300) : "error");
    return back("connect=error");
  }
}
