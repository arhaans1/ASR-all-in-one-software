import { openTeamPortal, portalSlug, SESSION_TTL, signStudentToken, UserFacingError } from "@asr/core";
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
  let slug: string | null;
  try {
    [contactId, slug] = await asUser(async (tx) => [await openTeamPortal(tx, subAccountId), await portalSlug(tx, subAccountId)] as const);
  } catch (error) {
    if (error instanceof UserFacingError) return new NextResponse(error.message, { status: 403, headers: { "content-type": "text/plain; charset=utf-8" } });
    throw error;
  }
  // The portal at its address name when it has one (docs/COURSES.md "Portal address"); signed in at both addresses.
  const home = new URL(`/learn/${slug ?? subAccountId}`, request.url);
  const res = NextResponse.redirect(home);
  const token = signStudentToken(subAccountId, contactId, SESSION_TTL);
  for (const path of new Set([`/learn/${subAccountId}`, home.pathname])) {
    res.cookies.set(LEARN_COOKIE, token, { httpOnly: true, secure: home.protocol === "https:", sameSite: "lax", path, maxAge: SESSION_TTL / 1000 });
    // Their own portal, not a preview of someone else's.
    res.cookies.delete({ name: LEARN_PREVIEW_COOKIE, path });
    res.cookies.delete({ name: LEARN_PREVIEW_BACK_COOKIE, path });
  }
  return res;
}
