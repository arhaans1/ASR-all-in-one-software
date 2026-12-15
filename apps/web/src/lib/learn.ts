import "server-only";
import { studentTeamUser, verifyStudentPreviewToken, verifyStudentToken } from "@asr/core";
import { getDatabase, withService, withServiceRolledBack, type UserTx } from "@asr/db";
import { cookies } from "next/headers";
import { cache } from "react";
import { LEARN_COOKIE, LEARN_PREVIEW_BACK_COOKIE, LEARN_PREVIEW_COOKIE } from "@/lib/edge-routes";
import { appUrl } from "@/lib/app-url";
import { appUserId } from "@/lib/team-portal";

/**
 * LEARN_PREVIEW_COOKIE: "Preview as member" (docs/COURSES.md), a team member's read-only look at the portal as one
 * student. LEARN_PREVIEW_BACK_COOKIE: where "Exit preview" goes back to (a path in the team app, checked again when used).
 */
export { LEARN_COOKIE, LEARN_PREVIEW_BACK_COOKIE, LEARN_PREVIEW_COOKIE };

const validSub = (sub: string) => /^[0-9a-f-]{36}$/i.test(sub);

/** The student a team member is previewing the portal as, or null. */
export async function previewStudent(subAccountId: string): Promise<string | null> {
  if (!validSub(subAccountId)) return null;
  return verifyStudentPreviewToken((await cookies()).get(LEARN_PREVIEW_COOKIE)?.value, subAccountId);
}

/**
 * The signed-in student (contact id) for this client's portal, or null. Null during a preview, so nothing a team member
 * clicks there acts as the student: every portal action starts here.
 */
export async function currentStudent(subAccountId: string): Promise<string | null> {
  if (!validSub(subAccountId)) return null;
  if (await previewStudent(subAccountId)) return null;
  const contactId = verifyStudentToken((await cookies()).get(LEARN_COOKIE)?.value, subAccountId);
  return contactId && (await ownSession(subAccountId, contactId)) ? contactId : null;
}

/**
 * A team member's own portal profile (docs/COURSES.md "Team in the portal") is a session for them only while they're
 * the one signed in to the app on this browser: once someone else signs in, the old portal session ends, and the home
 * page opens the portal as the new person. Only asked when someone is signed in to the app (members have no app login,
 * and a portal domain doesn't get the app's cookie); once per request.
 */
const ownSession = cache(async (subAccountId: string, contactId: string): Promise<boolean> => {
  const me = await appUserId();
  if (!me) return true;
  const owner = await withService(getDatabase(), (tx) => studentTeamUser(tx, subAccountId, contactId)).catch(() => null);
  return !owner || owner === me;
});

/** Who the portal pages show: the signed-in student, or the student a team member previews as (read only). */
export async function portalViewer(subAccountId: string): Promise<{ contactId: string; preview: boolean } | null> {
  const preview = await previewStudent(subAccountId);
  if (preview) return { contactId: preview, preview: true };
  const contactId = await currentStudent(subAccountId);
  return contactId ? { contactId, preview: false } : null;
}

/**
 * The portal pages' reads (app.student_*, withService after the signed session). In a preview they run in a
 * transaction that's rolled back, so the team member's look leaves nothing behind (last seen, notifications read).
 */
export async function portalTx<T>(fn: (tx: UserTx) => Promise<T>): Promise<T> {
  return (await cookies()).has(LEARN_PREVIEW_COOKIE) ? withServiceRolledBack(getDatabase(), fn) : withService(getDatabase(), fn);
}

/**
 * Where someone on the team turns member chat on (docs/COMMUNITY.md "Member chat"): Courses & Community → Settings →
 * "Let members message each other". Only for the team's own portal profile, or a team member's preview; null for
 * members. On the account's own portal domain the link goes to the app's address (APP_URL).
 */
export const chatSettingsHref = cache(async (subAccountId: string, viewer: { contactId: string; preview: boolean }, base: string): Promise<string | null> => {
  const team = viewer.preview || Boolean(await withService(getDatabase(), (tx) => studentTeamUser(tx, subAccountId, viewer.contactId)).catch(() => null));
  if (!team) return null;
  const path = `/s/${subAccountId}/learning/settings#member-chat`;
  return base === "" ? `${await appUrl()}${path}` : path;
});
