import { openTeamPortal, SESSION_TTL, signStudentToken, UserFacingError } from "@asr/core";
import { NextResponse } from "next/server";
import { LEARN_COOKIE, LEARN_PREVIEW_BACK_COOKIE, LEARN_PREVIEW_COOKIE } from "@/lib/learn";
import { asUser, requireSubAccount } from "@/lib/session";

export const dynamic = "force-dynamic";

/**
 * "Open member portal" (docs/COURSES.md "Team in the portal"): signs the team member in to this account's member portal
 * as themselves (their own Team contact, with every course and the community), like a student's sign-in link does.
 */
export async function GET(request: Request, { params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  await requireSubAccount(subAccountId);
  let contactId: string;
  try {
    contactId = await asUser((tx) => openTeamPortal(tx, subAccountId));
  } catch (error) {
    if (error instanceof UserFacingError) return new NextResponse(error.message, { status: 403, headers: { "content-type": "text/plain; charset=utf-8" } });
    throw error;
  }
  const home = new URL(`/learn/${subAccountId}`, request.url);
  const res = NextResponse.redirect(home);
  const path = `/learn/${subAccountId}`;
  res.cookies.set(LEARN_COOKIE, signStudentToken(subAccountId, contactId, SESSION_TTL), {
    httpOnly: true,
    secure: home.protocol === "https:",
    sameSite: "lax",
    path,
    maxAge: SESSION_TTL / 1000,
  });
  // Their own portal, not a preview of someone else's.
  res.cookies.delete({ name: LEARN_PREVIEW_COOKIE, path });
  res.cookies.delete({ name: LEARN_PREVIEW_BACK_COOKIE, path });
  return res;
}
