import { clickTriggerLink } from "@asr/core";
import { linkClickTracking } from "@asr/core/tracking";
import { getDatabase, withService } from "@asr/db";
import { NextResponse } from "next/server";
import { cookieReader } from "@/lib/tracker";

export const dynamic = "force-dynamic";

/** A trigger link in a message: records the click (and starts its automations), then redirects. */
export async function GET(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const cookie = cookieReader(request);
  const url = await withService(getDatabase(), (tx) =>
    clickTriggerLink(tx, token, (destination) => linkClickTracking({ headers: request.headers, cookie, destination, nowMs: Date.now() })),
  ).catch((error) => {
    console.error("trigger link failed", error);
    return null;
  });
  if (!url) return new Response("This link isn't valid any more.", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  return NextResponse.redirect(url, 302);
}
