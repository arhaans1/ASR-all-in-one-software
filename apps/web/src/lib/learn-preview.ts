import "server-only";
import { getContact, getMemberPortal, portalSlug, PREVIEW_NEW_MEMBER, PREVIEW_TTL, signStudentPreviewToken, UserFacingError } from "@asr/core";
import { cookies } from "next/headers";
import { LEARN_PREVIEW_BACK_COOKIE, LEARN_PREVIEW_COOKIE } from "@/lib/learn";
import { asUser } from "@/lib/session";

/**
 * "Preview as member" (docs/COURSES.md): opens the student portal as one student, read only, for 2 hours. Called from
 * the team's Students / Members lists after the module check; the contact is read as the team member (RLS), so they
 * can only preview people they can already see in this account.
 */
export async function startPortalPreview(subAccountId: string, contactId: string, to: string, back: string, secure: boolean, portalId: string = subAccountId): Promise<string> {
  // PREVIEW_NEW_MEMBER: someone with nothing yet ("View as"), no contact to check.
  if (contactId !== PREVIEW_NEW_MEMBER && (!/^[0-9a-f-]{36}$/i.test(contactId) || !(await asUser((tx) => getContact(tx, subAccountId, contactId))))) {
    throw new UserFacingError("That contact wasn't found.");
  }
  // One of the account's portals (docs/MULTI-PORTAL.md), at its address name when it has one (docs/COURSES.md
  // "Portal address"), and at /learn/<portal>.
  const slug = await asUser(async (tx) => {
    if (portalId !== subAccountId && !(await getMemberPortal(tx, subAccountId, portalId))) throw new UserFacingError("That community wasn't found.");
    return portalSlug(tx, portalId);
  });
  const at = `/learn/${slug ?? portalId}`;
  const jar = await cookies();
  const token = signStudentPreviewToken(portalId, contactId, PREVIEW_TTL);
  for (const path of new Set([`/learn/${portalId}`, at])) {
    const base = { httpOnly: true, secure, sameSite: "lax" as const, path, maxAge: PREVIEW_TTL / 1000 };
    jar.set(LEARN_PREVIEW_COOKIE, token, base);
    jar.set(LEARN_PREVIEW_BACK_COOKIE, back, base);
  }
  return `${at}${to}`;
}
