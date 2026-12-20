import { composioFailureReason, googleConnectViaComposio, googleDirectFallback, oauthApp, startComposioGoogle, UserFacingError } from "@asr/core";
import { NextResponse } from "next/server";
import { appUrl } from "@/lib/app-url";
import { asUser, requireNotOnboardingHeld, requireUser } from "@/lib/session";

export const dynamic = "force-dynamic";

/**
 * "Connect Google Calendar": sends the person to Google's approval screen. Through ASR's own Google app
 * (/api/calendar-oauth/google/start?for=me) whenever that's set up, the default since it was verified; through
 * Composio's managed Google app only when it isn't, or GOOGLE_CALENDAR_VIA_COMPOSIO=true forces it.
 */
export async function GET() {
  const user = await requireUser();
  // A client held by onboarding locks everywhere they work connects nothing until it's done.
  await requireNotOnboardingHeld();
  const origin = await appUrl();
  if (!googleConnectViaComposio()) {
    if (oauthApp("google")) return NextResponse.redirect(`${origin}/api/calendar-oauth/google/start?for=me`);
    return new Response("Not found", { status: 404 });
  }
  try {
    const redirect = await asUser((tx) => startComposioGoogle(tx, user.sub, `${origin}/api/google-calendar/callback`));
    return NextResponse.redirect(redirect);
  } catch (error) {
    const reason = composioFailureReason(error);
    // "setup" means the server's Composio settings need fixing (e.g. COMPOSIO_API_KEY isn't a valid project API key).
    if (!(error instanceof UserFacingError)) console.error(`google calendar connect failed (${reason})`, (error instanceof Error ? error.message : String(error)).replace(/\b[a-z]{2,4}_[\w*-]{2,}/gi, "[key]"));
    // Composio's settings are broken on our side: connect through ASR's own Google app instead (when it's set up), so
    // the person still reaches Google's screen and bookings still get Meet links. A direct connection wins anyway.
    if (googleDirectFallback(error)) return NextResponse.redirect(`${origin}/api/calendar-oauth/google/start?for=me`);
    return NextResponse.redirect(`${origin}/account/calendar?gcal=${reason === "setup" ? "setup" : "error"}`);
  }
}
