import { canConnectAgencyAnalytics, canSeeAgencySection, exchangeGaCode, GA_CALLBACK_PATH, saveAgencyGaLogin, saveClientGaLogin, UserFacingError, verifyGaState, type GaGrant } from "@asr/core";
import { NextResponse } from "next/server";
import { requestOrigin } from "@/lib/actions";
import { asUser, requireAgency, requireModule } from "@/lib/session";

export const dynamic = "force-dynamic";

/**
 * Google sends the person back here, for a client account's own Google Analytics connection or the agency's (the signed
 * state says which). The refresh token is encrypted when saved and never logged. Needs the session, and the person who
 * finishes must be the one who started.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const state = verifyGaState(url.searchParams.get("state") ?? "");
  if (!state) return new Response("This link has expired. Please try connecting again.", { status: 400 });
  const origin = await requestOrigin();
  let back: (q: string) => NextResponse;
  let save: (grant: GaGrant) => Promise<number | null>;
  if (state.agencyId) {
    const agencyId = state.agencyId;
    back = (q) => NextResponse.redirect(`${origin}/agency/${agencyId}/google-analytics?${q}`);
    const ctx = await requireAgency(agencyId);
    if (ctx.userId !== state.userId || !canSeeAgencySection(ctx, "google_analytics") || !canConnectAgencyAnalytics(ctx)) return new Response("Not allowed", { status: 403 });
    save = (grant) => asUser((tx) => saveAgencyGaLogin(tx, { agencyId, userId: ctx.userId }, grant)).then(() => null);
  } else {
    const subAccountId = state.subAccountId!;
    back = (q) => NextResponse.redirect(`${origin}/s/${subAccountId}/reporting/google-analytics?${q}`);
    const ctx = await requireModule(subAccountId, "reporting");
    if (ctx.userId !== state.userId) return new Response("Not allowed", { status: 403 });
    // RLS (app.can_client_ga) and saveClientGaLogin's own check decide whether this person may connect it.
    save = (grant) => asUser((tx) => saveClientGaLogin(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, grant)).then((p) => p.length);
  }
  const code = url.searchParams.get("code");
  if (!code) return back("connect=cancelled");
  try {
    const grant = await exchangeGaCode(code, `${origin}${GA_CALLBACK_PATH}`);
    const n = await save(grant);
    return back(`connect=ok${n == null ? "" : `&properties=${n}`}`);
  } catch (error) {
    if (error instanceof UserFacingError) return back(`connect=error&msg=${encodeURIComponent(error.message.slice(0, 200))}`);
    console.error("google-analytics: connect failed", error instanceof Error ? error.message.replace(/(token|code)=[^&\s]+/g, "$1=…").slice(0, 300) : "error");
    return back("connect=error");
  }
}
