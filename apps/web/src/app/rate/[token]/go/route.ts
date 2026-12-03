import { reviewSiteLink } from "@asr/core";
import { getDatabase, withAnon } from "@asr/db";
import { NextResponse, type NextRequest } from "next/server";

export const dynamic = "force-dynamic";

/** "Post a review": records the click and sends the contact to the account's review page (https links only). */
export async function GET(request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const url = await withAnon(getDatabase(), (tx) => reviewSiteLink(tx, token));
  if (!url) return NextResponse.redirect(new URL(`/rate/${encodeURIComponent(token)}`, request.url), 303);
  return NextResponse.redirect(url, 303);
}
