import { finishZoomConnection } from "@asr/core";
import { NextResponse } from "next/server";
import { appUrl } from "@/lib/app-url";
import { asUser, requireUser } from "@/lib/session";

export const dynamic = "force-dynamic";

/** Back from Zoom: checks with Composio that this person's connection is active. */
export async function GET() {
  const user = await requireUser();
  const origin = await appUrl();
  const result = await asUser((tx) => finishZoomConnection(tx, user.sub)).catch((error) => {
    console.error("zoom callback failed", error);
    return "failed" as const;
  });
  return NextResponse.redirect(`${origin}/account/calendar?zoom=${result}`);
}
