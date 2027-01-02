import { safePortalNext, studentSignedIn, verifyStudentToken } from "@asr/core";
import { NextResponse } from "next/server";
import { memberNow, openStudentSession, portalService } from "@/lib/learn";
import { portalBase, portalHome, portalIdOf } from "@/lib/portal-base";

export const dynamic = "force-dynamic";

/**
 * Sign-in link from the email: swaps the 24-hour link for a 30-day session cookie. On the account's portal domain
 * (docs/COURSES.md "Portal domain") the cookie is for the whole domain and they land on its home page; at its address name
 * ("Portal address") it is for /learn/<slug>. `?next=` (a share link they opened signed out, "Share links") is where they land.
 */
export async function GET(request: Request, { params }: { params: Promise<{ subAccountId: string; token: string }> }) {
  const { subAccountId, token } = await params;
  const base = await portalBase(subAccountId);
  const next = safePortalNext(new URL(request.url).searchParams.get("next"));
  const home = new URL(portalHome(base), request.url);
  const landing = next ? new URL(`${base}${next}`, request.url) : home;
  // A link and its session are for one portal (docs/MULTI-PORTAL.md): this one.
  const portalId = await portalIdOf(subAccountId);
  const signed = verifyStudentToken(token, portalId);
  if (!signed) return NextResponse.redirect(new URL(portalHome(base, "?expired=1"), request.url));
  const contactId = await memberNow(signed);
  // "Signed in to the student portal" automations; a failure here never blocks the sign-in.
  await portalService((tx) => studentSignedIn(tx, subAccountId, contactId)).catch((e) => console.error("student sign-in automations", e));
  const res = NextResponse.redirect(landing);
  openStudentSession(res.cookies, { portalId, base, contactId, secure: home.protocol === "https:" });
  return res;
}
