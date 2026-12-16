import { sql } from "drizzle-orm";
import type { UserTx } from "@asr/db";
import { isPermissionDenied, UserFacingError } from "./errors";

/**
 * "Open member portal" (docs/COURSES.md "Team in the portal"): the signed-in person's own portal contact in this client
 * account, linked (or made) now if they have Courses or Community here. The app then signs them in to the portal as that
 * contact: their own identity there, with every course and the community, not a preview of someone else.
 */
export async function openTeamPortal(tx: UserTx, subAccountId: string): Promise<string> {
  try {
    const [row] = (await tx.execute<{ id: string | null }>(sql`select app.team_portal_contact(${subAccountId}) as id`)) as unknown as { id: string | null }[];
    if (!row?.id) throw new UserFacingError("You need Courses or Community in this account to open the member portal.");
    return row.id;
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("You need Courses or Community in this account to open the member portal.");
    throw error;
  }
}

/**
 * "Open member portal" in one round trip: the person's portal contact (as openTeamPortal) and the portal's address name,
 * if it has one (docs/COURSES.md "Portal address"), so the sign-in can go straight to the portal's own address. The
 * account's first portal (its id is the account's; docs/MULTI-PORTAL.md): an account with several has a settings row each.
 */
export async function openTeamPortalHome(tx: UserTx, subAccountId: string): Promise<{ contactId: string; slug: string | null }> {
  const denied = () => new UserFacingError("You need Courses or Community in this account to open the member portal.");
  try {
    const [row] = (await tx.execute<{ id: string | null; slug: string | null }>(
      sql`select app.team_portal_contact(${subAccountId}) as id, (select ps.slug from public.portal_settings ps where ps.portal_id = ${subAccountId}) as slug`,
    )) as unknown as { id: string | null; slug: string | null }[];
    if (!row?.id) throw denied();
    return { contactId: row.id, slug: row.slug ?? null };
  } catch (error) {
    if (isPermissionDenied(error)) throw denied();
    throw error;
  }
}

/** Whether the signed-in person has their own portal profile here (Courses or Community), without making it yet. */
export async function canOpenTeamPortal(tx: UserTx, subAccountId: string): Promise<boolean> {
  const [row] = (await tx.execute<{ ok: boolean }>(
    sql`select (app.can(${subAccountId}, 'courses.view') or app.can(${subAccountId}, 'community.view')) as ok`,
  )) as unknown as { ok: boolean }[];
  return row?.ok === true;
}

/**
 * The app login a portal session's contact belongs to (the team's own portal profile, docs/COURSES.md "Team in the
 * portal"), or null for a member. app_service, after the signed student session: the portal ends a team session when
 * someone else is signed in to the app on that browser.
 */
export async function studentTeamUser(tx: UserTx, subAccountId: string, contactId: string): Promise<string | null> {
  const [row] = (await tx.execute<{ u: string | null }>(sql`select app.student_team_user(${subAccountId}, ${contactId}) as u`)) as unknown as { u: string | null }[];
  return row?.u ?? null;
}
