import "server-only";
import { getContact, portalSlug, PREVIEW_NEW_MEMBER, PREVIEW_TTL, signStudentPreviewToken, UserFacingError } from "@asr/core";
import { cookies } from "next/headers";
import { LEARN_PREVIEW_BACK_COOKIE, LEARN_PREVIEW_COOKIE } from "@/lib/learn";
import { asUser } from "@/lib/session";

/**
 * "Preview as member" (docs/COURSES.md): opens the student portal as one student, read only, for 2 hours. Called from
 * the team's Students / Members lists after the module check; the contact is read as the team member (RLS), so they
 * can only preview people they can already see in this account.
 */
export async function startPortalPreview(subAccountId: string, contactId: string, to: string, back: string, secure: boolean): Promise<string> {
  // PREVIEW_NEW_MEMBER: someone with nothing yet ("View as"), no contact to check.
  if (contactId !== PREVIEW_NEW_MEMBER && (!/^[0-9a-f-]{36}$/i.test(contactId) || !(await asUser((tx) => getContact(tx, subAccountId, contactId))))) {
    throw new UserFacingError("That contact wasn't found.");
  }
  // At the portal's address name when it has one (docs/COURSES.md "Portal address"), and at /learn/<account>.
  const at = `/learn/${(await asUser((tx) => portalSlug(tx, subAccountId))) ?? subAccountId}`;
  const jar = await cookies();
  const token = signStudentPreviewToken(subAccountId, contactId, PREVIEW_TTL);
  for (const path of new Set([`/learn/${subAccountId}`, at])) {
    const base = { httpOnly: true, secure, sameSite: "lax" as const, path, maxAge: PREVIEW_TTL / 1000 };
    jar.set(LEARN_PREVIEW_COOKIE, token, base);
    jar.set(LEARN_PREVIEW_BACK_COOKIE, back, base);
  }
  return `${at}${to}`;
}
