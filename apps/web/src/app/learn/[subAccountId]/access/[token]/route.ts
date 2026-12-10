import { SESSION_TTL, signStudentToken, studentSignedIn, verifyStudentToken } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { NextResponse } from "next/server";
import { LEARN_COOKIE, LEARN_PREVIEW_COOKIE } from "@/lib/learn";

export const dynamic = "force-dynamic";

/** Sign-in link from the email: swaps the 24-hour link for a 30-day session cookie. */
export async function GET(request: Request, { params }: { params: Promise<{ subAccountId: string; token: string }> }) {
  const { subAccountId, token } = await params;
  const home = new URL(`/learn/${subAccountId}`, request.url);
  const contactId = verifyStudentToken(token, subAccountId);
  if (!contactId) return NextResponse.redirect(new URL(`${home.pathname}?expired=1`, request.url));
  // "Signed in to the student portal" automations; a failure here never blocks the sign-in.
  await withService(getDatabase(), (tx) => studentSignedIn(tx, subAccountId, contactId)).catch((e) => console.error("student sign-in automations", e));
  const res = NextResponse.redirect(home);
  res.cookies.set(LEARN_COOKIE, signStudentToken(subAccountId, contactId, SESSION_TTL), {
    httpOnly: true,
    secure: home.protocol === "https:",
    sameSite: "lax",
    path: `/learn/${subAccountId}`,
    maxAge: SESSION_TTL / 1000,
  });
  // Signing in for real ends a team member's preview in this browser.
  res.cookies.delete({ name: LEARN_PREVIEW_COOKIE, path: `/learn/${subAccountId}` });
  return res;
}
