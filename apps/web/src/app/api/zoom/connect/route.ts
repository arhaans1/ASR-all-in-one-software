import { startZoomConnection, UserFacingError, zoomConfigured, zoomFailureReason } from "@asr/core";
import { NextResponse } from "next/server";
import { appUrl } from "@/lib/app-url";
import { asUser, requireNotOnboardingHeld, requireUser } from "@/lib/session";

export const dynamic = "force-dynamic";

/** "Connect Zoom": sends the person to Zoom's approval screen (through Composio's managed app). */
export async function GET() {
  const user = await requireUser();
  // A client held by onboarding locks everywhere they work connects nothing until it's done.
  await requireNotOnboardingHeld();
  if (!zoomConfigured()) return new Response("Not found", { status: 404 });
  const origin = await appUrl();
  try {
    const redirect = await asUser((tx) => startZoomConnection(tx, user.sub, `${origin}/api/zoom/callback`));
    return NextResponse.redirect(redirect);
  } catch (error) {
    const reason = zoomFailureReason(error);
    // "setup" means the server's Composio settings need fixing (e.g. COMPOSIO_API_KEY isn't a valid project API key).
    if (!(error instanceof UserFacingError)) console.error(`zoom connect failed (${reason})`, (error instanceof Error ? error.message : String(error)).replace(/\b[a-z]{2,4}_[\w*-]{2,}/gi, "[key]"));
    return NextResponse.redirect(`${origin}/account/calendar?zoom=${reason === "setup" ? "setup" : "error"}`);
  }
}
