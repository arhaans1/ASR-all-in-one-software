import "server-only";
import { getContact, PREVIEW_NEW_MEMBER, PREVIEW_TTL, signStudentPreviewToken, UserFacingError } from "@asr/core";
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
  const jar = await cookies();
  const base = { httpOnly: true, secure, sameSite: "lax" as const, path: `/learn/${subAccountId}`, maxAge: PREVIEW_TTL / 1000 };
  jar.set(LEARN_PREVIEW_COOKIE, signStudentPreviewToken(subAccountId, contactId, PREVIEW_TTL), base);
  jar.set(LEARN_PREVIEW_BACK_COOKIE, back, base);
  return `/learn/${subAccountId}${to}`;
}
