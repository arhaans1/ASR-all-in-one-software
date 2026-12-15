import "server-only";
import { portalLinkMessage, portalTarget, portalUrl, sendStudentLink, UserFacingError, type PortalLinkResult } from "@asr/core";
import { getDatabase, withService, type UserTx } from "@asr/db";

export type PortalLinkOutcome = { status: PortalLinkResult | "blocked"; reason: string | null; message: string; portalUrl: string };

/**
 * Emails someone a sign-in link to the student portal after the team gave them access to a course or community
 * (`invite`: a welcome email whose link works 7 days) or when the team sends one again. The link is at the portal's own
 * address (docs/COURSES.md "Portal address"), else on the app's address (`origin`). The course or community is
 * read as the team member (`as`: RLS), so they must be able to see it; only then is the link sent the same way the
 * portal's own sign-in form sends it (withService: app.student_lookup and app.queue_system_email).
 */
export async function emailPortalLink(
  as: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>,
  subAccountId: string,
  email: string,
  target: { courseId: string } | { communityId: string },
  opts: { invite: boolean; origin: string },
): Promise<PortalLinkOutcome> {
  // The course's or community's own portal (docs/MULTI-PORTAL.md): its address, and a session for it only.
  const [t, link] = await as(async (tx) => {
    const found = await portalTarget(tx, subAccountId, target);
    return [found, await portalUrl(tx, found?.portalId ?? subAccountId, opts.origin)] as const;
  });
  if (!t) throw new UserFacingError("courseId" in target ? "That course wasn't found." : "That community wasn't found.");
  if (t.problem) return { status: "blocked", reason: t.problem, message: portalLinkMessage("no_access", t.problem, opts.invite), portalUrl: link };
  let status: PortalLinkResult;
  try {
    status = await withService(getDatabase(), (tx) => sendStudentLink(tx, subAccountId, email, opts.origin, {}, { ...(opts.invite ? { invite: t.name } : {}), portalId: t.portalId }));
  } catch (error) {
    console.error("portal link failed", error);
    status = "failed";
  }
  return { status, reason: null, message: portalLinkMessage(status, null, opts.invite), portalUrl: link };
}

/**
 * "Send sign-in link" from Members & access (docs/COURSES.md "Courses & Community area"): a fresh 24-hour link for
 * someone with any access in the portal. The address comes from the contact, read as the team member (RLS), so they
 * must be able to see the person; the link goes out the way the portal's own sign-in form sends it.
 */
export async function emailPortalSignIn(subAccountId: string, email: string, origin: string, portalId: string = subAccountId): Promise<PortalLinkResult> {
  try {
    // A portal other than the first (docs/MULTI-PORTAL.md): its address, scoped to it (sendStudentLink sets the scope).
    return await withService(getDatabase(), (tx) => sendStudentLink(tx, subAccountId, email, origin, {}, portalId === subAccountId ? {} : { portalId }));
  } catch (error) {
    console.error("portal link failed", error);
    return "failed";
  }
}
