import { SESSION_TTL, signStudentToken, verifyStudentToken } from "@asr/core";
import { NextResponse } from "next/server";
import { LEARN_COOKIE } from "@/lib/learn";

export const dynamic = "force-dynamic";

/** Sign-in link from the email: swaps the 24-hour link for a 30-day session cookie. */
export async function GET(request: Request, { params }: { params: Promise<{ subAccountId: string; token: string }> }) {
  const { subAccountId, token } = await params;
  const home = new URL(`/learn/${subAccountId}`, request.url);
  const contactId = verifyStudentToken(token, subAccountId);
  if (!contactId) return NextResponse.redirect(new URL(`${home.pathname}?expired=1`, request.url));
  const res = NextResponse.redirect(home);
  res.cookies.set(LEARN_COOKIE, signStudentToken(subAccountId, contactId, SESSION_TTL), {
    httpOnly: true,
    secure: home.protocol === "https:",
    sameSite: "lax",
    path: `/learn/${subAccountId}`,
    maxAge: SESSION_TTL / 1000,
  });
  return res;
}
