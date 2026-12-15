import { portals, type UserTx } from "@asr/db";
import { and, asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { ensureGeneralCommunity } from "./community";
import { isPermissionDenied, UserFacingError } from "./errors";

/**
 * A client account's member portals (docs/MULTI-PORTAL.md): in the app each is a "community" with its own name, branding,
 * address, domain, courses, groups and members. The first one's id is the account's own, so the account's existing
 * addresses, sign-in links and sessions are its first portal's.
 */
export type MemberPortal = { id: string; name: string; status: "active" | "archived"; position: number; first: boolean; createdAt: Date };

const columns = { id: portals.id, name: portals.name, status: portals.status, position: portals.position, createdAt: portals.createdAt, subAccountId: portals.subAccountId };
const toPortal = (r: { id: string; name: string; status: string; position: number; createdAt: Date; subAccountId: string }): MemberPortal => ({
  id: r.id,
  name: r.name,
  status: r.status === "archived" ? "archived" : "active",
  position: r.position,
  first: r.id === r.subAccountId,
  createdAt: r.createdAt,
});

/** The account's portals, the first one first (RLS: Courses or Community). */
export async function listMemberPortals(tx: UserTx, subAccountId: string): Promise<MemberPortal[]> {
  const rows = await tx.select(columns).from(portals).where(eq(portals.subAccountId, subAccountId)).orderBy(asc(portals.position), asc(portals.createdAt));
  return rows.map(toPortal).sort((a, b) => Number(b.first) - Number(a.first));
}

/** One of the account's portals, or null (not this account's, or not visible: RLS). */
export async function getMemberPortal(tx: UserTx, subAccountId: string, portalId: string): Promise<MemberPortal | null> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(portalId)) return null;
  const [row] = await tx.select(columns).from(portals).where(and(eq(portals.subAccountId, subAccountId), eq(portals.id, portalId))).limit(1);
  return row ? toPortal(row) : null;
}

function denied(error: unknown): never {
  if (isPermissionDenied(error)) throw new UserFacingError("Only account admins can change communities.");
  throw error;
}

type PortalScope = { agencyId: string; subAccountId: string; userId: string };

const portalName = z.string().trim().min(1, "Name the community").max(80, "Keep the name under 80 characters");
const isUuid = (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

async function mustGet(tx: UserTx, subAccountId: string, portalId: string): Promise<MemberPortal> {
  const p = await getMemberPortal(tx, subAccountId, portalId);
  if (!p) throw new UserFacingError("That community isn't there any more.");
  return p;
}

/**
 * A new portal (community) in the account, after the others (docs/MULTI-PORTAL.md "In the CRM"). Account admins (RLS:
 * portals_write). Its main community is made with it and takes its name (where the person can manage the community;
 * else when an admin first opens it), its look falls back to the brand kit, and its address is /learn/<its id> until it
 * gets a name or a domain.
 */
export async function createMemberPortal(tx: UserTx, scope: PortalScope, name: string): Promise<MemberPortal> {
  const clean = portalName.parse(name);
  try {
    const [row] = await tx.execute<{ id: string }>(sql`
      insert into public.portals (agency_id, sub_account_id, name, position, created_by)
      values (${scope.agencyId}, ${scope.subAccountId}, ${clean},
        (select coalesce(max(position), 0) + 1 from public.portals where sub_account_id = ${scope.subAccountId}), ${scope.userId})
      returning id`);
    await ensureGeneralCommunity(tx, { agencyId: scope.agencyId, subAccountId: scope.subAccountId, portalId: row!.id });
    return mustGet(tx, scope.subAccountId, row!.id);
  } catch (error) {
    return denied(error);
  }
}

/** Renames a portal: the team's name for it (the portal's own name for members is in its Branding). */
export async function renameMemberPortal(tx: UserTx, subAccountId: string, portalId: string, name: string): Promise<MemberPortal> {
  const clean = portalName.parse(name);
  await mustGet(tx, subAccountId, portalId);
  try {
    await tx.update(portals).set({ name: clean }).where(and(eq(portals.subAccountId, subAccountId), eq(portals.id, portalId)));
  } catch (error) {
    return denied(error);
  }
  return mustGet(tx, subAccountId, portalId);
}

/**
 * Archives or restores a portal. An archived portal's addresses and domain stop opening (app.portal_route,
 * app.resolve_domain) and its members can't sign in there; nothing in it is deleted, and restoring brings it back.
 * The first portal can't be archived (the portal_guard trigger refuses it too).
 */
export async function setMemberPortalStatus(tx: UserTx, subAccountId: string, portalId: string, status: "active" | "archived"): Promise<MemberPortal> {
  const p = await mustGet(tx, subAccountId, portalId);
  if (p.first && status === "archived") throw new UserFacingError("The first community can't be archived: the account's own portal address is its.");
  try {
    await tx.update(portals).set({ status }).where(and(eq(portals.subAccountId, subAccountId), eq(portals.id, portalId)));
  } catch (error) {
    return denied(error);
  }
  return mustGet(tx, subAccountId, portalId);
}

/**
 * Moves a course to another portal (docs/MULTI-PORTAL.md "In the CRM"), with its group. Access to the course moves with
 * it: its students become members of the new portal. Links that would cross portals are removed: a group in the old
 * portal that included the course, the course's group including courses of the old portal, and bundles across portals.
 */
export async function moveCourseToPortal(tx: UserTx, scope: Omit<PortalScope, "userId">, courseId: string, portalId: string): Promise<{ moved: boolean }> {
  if (!isUuid(courseId)) throw new UserFacingError("Course not found.");
  const target = await mustGet(tx, scope.subAccountId, portalId);
  if (target.status !== "active") throw new UserFacingError("Restore that community first: it's archived.");
  const [course] = await tx.execute<{ portal_id: string }>(sql`select portal_id from public.courses where id = ${courseId} and sub_account_id = ${scope.subAccountId}`);
  if (!course) throw new UserFacingError("Course not found.");
  if (course.portal_id === portalId) return { moved: false };
  try {
    await tx.execute(sql`update public.courses set portal_id = ${portalId} where id = ${courseId} and sub_account_id = ${scope.subAccountId}`);
    // Its group follows (the portal_default trigger keeps a course's group in its course's portal).
    await tx.execute(sql`update public.communities set portal_id = ${portalId} where course_id = ${courseId} and sub_account_id = ${scope.subAccountId}`);
    await tx.execute(sql`
      delete from public.community_course_access a
      where a.sub_account_id = ${scope.subAccountId}
        and ((a.course_id = ${courseId} and exists (select 1 from public.communities x where x.id = a.community_id and x.portal_id <> ${portalId}))
          or (exists (select 1 from public.communities g where g.id = a.community_id and g.course_id = ${courseId})
            and exists (select 1 from public.courses c where c.id = a.course_id and c.portal_id <> ${portalId})))`);
    await tx.execute(sql`
      delete from public.course_bundle_items b
      where b.sub_account_id = ${scope.subAccountId}
        and ((b.bundle_id = ${courseId} and exists (select 1 from public.courses c where c.id = b.course_id and c.portal_id <> ${portalId}))
          or (b.course_id = ${courseId} and exists (select 1 from public.courses c where c.id = b.bundle_id and c.portal_id <> ${portalId})))`);
  } catch (error) {
    return denied(error);
  }
  return { moved: true };
}

/** Which portal a course is in (as the person: RLS), or null. */
export async function coursePortalId(tx: UserTx, subAccountId: string, courseId: string): Promise<string | null> {
  if (!isUuid(courseId)) return null;
  const [r] = await tx.execute<{ portal_id: string }>(sql`select portal_id from public.courses where id = ${courseId} and sub_account_id = ${subAccountId}`);
  return r?.portal_id ?? null;
}

/** Which portal a community (main community or group) is in (as the person: RLS), or null. */
export async function communityPortalId(tx: UserTx, subAccountId: string, communityId: string): Promise<string | null> {
  if (!isUuid(communityId)) return null;
  const [r] = await tx.execute<{ portal_id: string }>(sql`select portal_id from public.communities where id = ${communityId} and sub_account_id = ${subAccountId}`);
  return r?.portal_id ?? null;
}
