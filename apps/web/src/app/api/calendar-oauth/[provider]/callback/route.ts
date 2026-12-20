import { canManage, disconnectMyComposioGoogle, exchangeCode, saveCalendarConnection, saveMyCalendarConnection, UserFacingError, verifyState, type SyncProvider } from "@asr/core";
import { NextResponse } from "next/server";
import { requestOrigin } from "@/lib/actions";
import { asUser, requireModule, requireUser } from "@/lib/session";

export const dynamic = "force-dynamic";

/** Google / Microsoft send the admin back here after they allow access. */
export async function GET(request: Request, { params }: { params: Promise<{ provider: string }> }) {
  const { provider } = await params;
  const url = new URL(request.url);
  const state = verifyState(url.searchParams.get("state") ?? "");
  if ((provider !== "google" && provider !== "microsoft") || !state) return new Response("This link has expired. Please try connecting again.", { status: 400 });
  const origin = await requestOrigin();
  if (state.target === "user") {
    const mine = (q: string) => NextResponse.redirect(`${origin}/account/calendar?sync=${q}`);
    const user = await requireUser();
    if (user.sub !== state.userId) return new Response("Not allowed", { status: 403 });
    const code = url.searchParams.get("code");
    if (!code) return mine("cancelled");
    try {
      const tokens = await exchangeCode(provider as SyncProvider, code, `${origin}/api/calendar-oauth/${provider}/callback`);
      await asUser((tx) => saveMyCalendarConnection(tx, user.sub, provider as SyncProvider, tokens));
      // Reconnected directly: a Google Calendar connected earlier through Composio is retired (at Composio too), so it
      // can't come back if this one is later disconnected. Best effort; the direct connection wins either way.
      if (provider === "google")
        await asUser((tx) => disconnectMyComposioGoogle(tx, user.sub)).catch((error) => console.error("retiring the Composio Google connection failed", error instanceof Error ? error.message : error));
      return mine("connected");
    } catch (error) {
      if (!(error instanceof UserFacingError)) console.error("own calendar connect failed", error);
      return mine("error");
    }
  }
  const back = (q: string) => NextResponse.redirect(`${origin}/s/${state.subAccountId}/calendars/${state.calendarId}?sync=${q}`);
  const ctx = await requireModule(state.subAccountId, "calendars");
  // The person finishing must be the admin who started.
  if (ctx.userId !== state.userId || !canManage(ctx.level)) return new Response("Not allowed", { status: 403 });
  const code = url.searchParams.get("code");
  if (!code) return back("cancelled");
  try {
    const tokens = await exchangeCode(provider as SyncProvider, code, `${origin}/api/calendar-oauth/${provider}/callback`);
    await asUser((tx) =>
      saveCalendarConnection(tx, { agencyId: ctx.agency.id, subAccountId: state.subAccountId, calendarId: state.calendarId, userId: ctx.userId }, provider as SyncProvider, tokens),
    );
    return back("connected");
  } catch (error) {
    if (!(error instanceof UserFacingError)) console.error("calendar connect failed", error);
    return back("error");
  }
}
