import { startZoomConnection, UserFacingError, zoomConfigured } from "@asr/core";
import { NextResponse } from "next/server";
import { appUrl } from "@/lib/app-url";
import { asUser, requireUser } from "@/lib/session";

export const dynamic = "force-dynamic";

/** "Connect Zoom": sends the person to Zoom's approval screen (through Composio's managed app). */
export async function GET() {
  if (!zoomConfigured()) return new Response("Not found", { status: 404 });
  const user = await requireUser();
  const origin = await appUrl();
  try {
    const redirect = await asUser((tx) => startZoomConnection(tx, user.sub, `${origin}/api/zoom/callback`));
    return NextResponse.redirect(redirect);
  } catch (error) {
    if (!(error instanceof UserFacingError)) console.error("zoom connect failed", error);
    return NextResponse.redirect(`${origin}/account/calendar?zoom=error`);
  }
}
