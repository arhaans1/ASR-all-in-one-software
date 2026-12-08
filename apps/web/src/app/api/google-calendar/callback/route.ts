import { finishComposioGoogle } from "@asr/core";
import { NextResponse } from "next/server";
import { appUrl } from "@/lib/app-url";
import { asUser, requireUser } from "@/lib/session";

export const dynamic = "force-dynamic";

/** Back from Google: checks with Composio that this person's Google Calendar connection is active. */
export async function GET() {
  const user = await requireUser();
  const origin = await appUrl();
  const result = await asUser((tx) => finishComposioGoogle(tx, user.sub)).catch((error) => {
    console.error("google calendar callback failed", error instanceof Error ? error.message : error);
    return "failed" as const;
  });
  return NextResponse.redirect(`${origin}/account/calendar?gcal=${result}`);
}
