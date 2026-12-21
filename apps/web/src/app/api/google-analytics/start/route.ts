import { canConnectAgencyAnalytics, canSeeAgencySection, gaAuthorizeUrl, GA_CALLBACK_PATH, gaClientAccess, googleAnalyticsEnabled, MANAGED_GA_DENIED, CLIENT_GA_DENIED, signGaState } from "@asr/core";
import { NextResponse } from "next/server";
import { requestOrigin } from "@/lib/actions";
import { asUser, requireAgency, requireModule } from "@/lib/session";

export const dynamic = "force-dynamic";

/**
 * Starts Google's consent screen for Google Analytics (docs/GOOGLE_ANALYTICS.md "Connecting"): a client account's own
 * Google account (`?sub=<client account>`) or the agency's (`?agency=<agency>`). Read-only scope; the signed state says
 * who started it, for 10 minutes.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const subAccountId = url.searchParams.get("sub") ?? "";
  const agencyId = url.searchParams.get("agency") ?? "";
  if (!googleAnalyticsEnabled()) return new Response("Not found", { status: 404 });
  const origin = await requestOrigin();
  const callback = `${origin}${GA_CALLBACK_PATH}`;
  if (agencyId) {
    if (!/^[0-9a-f-]{36}$/i.test(agencyId)) return new Response("Not found", { status: 404 });
    const ctx = await requireAgency(agencyId);
    if (!canSeeAgencySection(ctx, "google_analytics") || !canConnectAgencyAnalytics(ctx)) return new Response("Not allowed", { status: 403 });
    return NextResponse.redirect(gaAuthorizeUrl(callback, signGaState({ agencyId, userId: ctx.userId })));
  }
  if (!/^[0-9a-f-]{36}$/i.test(subAccountId)) return new Response("Not found", { status: 404 });
  const ctx = await requireModule(subAccountId, "reporting");
  // Self-managed accounts' admins, or the agency's Google Analytics people (app.can_client_ga).
  const access = await asUser((tx) => gaClientAccess(tx, subAccountId));
  if (!access.allowed) return NextResponse.redirect(`${origin}/s/${subAccountId}/reporting/google-analytics?connect=error&msg=${encodeURIComponent(access.managed ? MANAGED_GA_DENIED : CLIENT_GA_DENIED)}`);
  return NextResponse.redirect(gaAuthorizeUrl(callback, signGaState({ subAccountId, userId: ctx.userId })));
}
