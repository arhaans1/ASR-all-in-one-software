import { appOrigin, googleSignInConfigured, safePortalNext, studentGoogleAuthUrl } from "@asr/core";
import { NextResponse } from "next/server";
import { portalBase, portalHome, portalIdOf } from "@/lib/portal-base";

export const dynamic = "force-dynamic";

/** "Continue with Google" on the student sign-in page (also on a client's own domain). */
export async function GET(request: Request, { params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(subAccountId)) return new Response("Not found", { status: 404 });
  const url = new URL(request.url);
  const host = request.headers.get("x-forwarded-host") ?? url.host;
  const proto = request.headers.get("x-forwarded-proto") ?? url.protocol.replace(":", "");
  const portal = `${proto}://${host}`;
  if (!googleSignInConfigured()) return NextResponse.redirect(new URL(portalHome(await portalBase(subAccountId), "?google=off"), portal));
  // Google sends everyone back to the main app address; the portal address rides along in the signed state.
  return NextResponse.redirect(studentGoogleAuthUrl(subAccountId, portal, appOrigin() ?? portal, safePortalNext(url.searchParams.get("next")), await portalIdOf(subAccountId)));
}
