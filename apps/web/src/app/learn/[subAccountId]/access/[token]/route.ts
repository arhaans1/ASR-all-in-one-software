import { SESSION_TTL, safePortalNext, signStudentToken, studentSignedIn, verifyStudentToken } from "@asr/core";
import { NextResponse } from "next/server";
import { LEARN_COOKIE, LEARN_PREVIEW_COOKIE, LEARN_SIGNED_OUT_COOKIE, portalService } from "@/lib/learn";
import { portalBase, portalCookiePaths, portalHome, portalIdOf } from "@/lib/portal-base";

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
  const contactId = verifyStudentToken(token, portalId);
  if (!contactId) return NextResponse.redirect(new URL(portalHome(base, "?expired=1"), request.url));
  // "Signed in to the student portal" automations; a failure here never blocks the sign-in.
  await portalService((tx) => studentSignedIn(tx, subAccountId, contactId)).catch((e) => console.error("student sign-in automations", e));
  const res = NextResponse.redirect(landing);
  res.cookies.set(LEARN_COOKIE, signStudentToken(portalId, contactId, SESSION_TTL), {
    httpOnly: true,
    secure: home.protocol === "https:",
    sameSite: "lax",
    path: base || "/",
    maxAge: SESSION_TTL / 1000,
  });
  // Signing in for real ends a team member's preview in this browser.
  for (const path of portalCookiePaths(portalId, base)) {
    res.cookies.delete({ name: LEARN_PREVIEW_COOKIE, path });
    res.cookies.delete({ name: LEARN_SIGNED_OUT_COOKIE, path });
  }
  return res;
}
