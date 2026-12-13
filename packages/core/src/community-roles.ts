import { communityRoles, contacts, type UserTx } from "@asr/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { hasPgCode, isPermissionDenied, UserFacingError } from "./errors";

// Roles and moderation (docs/COMMUNITY.md "Roles and moderation"). The account's owner is owner of the main community
// and every group, other team members who can moderate the community are admins, and the team can make a member a
// moderator of the main community or one group (community_roles). Owners, admins and moderators moderate in the
// portal (app.student_mod_*, after the signed student session).

const one = async <T>(tx: UserTx, q: ReturnType<typeof sql>) => (await tx.execute<{ r: T }>(sql`select ${q} as r`))[0]?.r ?? null;
const uuid = z.uuid();

export type CommunityRole = "owner" | "admin" | "moderator";
/** Roles the team gives by hand. Owner comes from owning the account. */
export const ASSIGNABLE_COMMUNITY_ROLES = ["moderator", "admin"] as const;
export type AssignableCommunityRole = (typeof ASSIGNABLE_COMMUNITY_ROLES)[number];
export const COMMUNITY_ROLE_LABEL: Record<CommunityRole | "team", string> = { owner: "Owner", admin: "Admin", moderator: "Moderator", team: "Team" };

const NOT_ALLOWED = "Only admins and moderators of the community can change roles.";

/** People given a role by hand in one community (RLS: the community module). */
export async function listCommunityRoles(tx: UserTx, subAccountId: string, communityId: string) {
  return tx
    .select({
      contactId: communityRoles.contactId,
      role: communityRoles.role,
      name: sql<string>`coalesce(nullif(trim(concat_ws(' ', ${contacts.firstName}, ${contacts.lastName})), ''), ${contacts.email}, 'Contact')`,
      email: contacts.email,
      team: sql<boolean>`${contacts.teamUserId} is not null`,
    })
    .from(communityRoles)
    .innerJoin(contacts, eq(contacts.id, communityRoles.contactId))
    .where(and(eq(communityRoles.subAccountId, subAccountId), eq(communityRoles.communityId, communityId)))
    .orderBy(contacts.firstName)
    .limit(500);
}

/**
 * Gives these contacts a role in one community, or takes it away (role null). Returns how many changed. Admins and
 * people who can moderate the community (RLS).
 */
export async function setCommunityRole(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string },
  communityId: string,
  contactIds: string[],
  role: AssignableCommunityRole | null,
): Promise<number> {
  if (!uuid.safeParse(communityId).success) throw new UserFacingError("Pick the main community or a group.");
  const ids = z.array(uuid).min(1, "Pick at least one person").max(500, "Pick at most 500 people at a time").parse(contactIds);
  if (role !== null && !ASSIGNABLE_COMMUNITY_ROLES.includes(role)) throw new UserFacingError("Pick moderator or admin.");
  try {
    if (role === null) {
      const gone = await tx
        .delete(communityRoles)
        .where(and(eq(communityRoles.subAccountId, scope.subAccountId), eq(communityRoles.communityId, communityId), inArray(communityRoles.contactId, ids)))
        .returning({ id: communityRoles.id });
      return gone.length;
    }
    const people = await tx.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.subAccountId, scope.subAccountId), inArray(contacts.id, ids)));
    if (!people.length) throw new UserFacingError("Those people aren't in this account.");
    const rows = await tx
      .insert(communityRoles)
      .values(people.map((p) => ({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, communityId, contactId: p.id, role })))
      .onConflictDoUpdate({ target: [communityRoles.communityId, communityRoles.contactId], set: { role, updatedAt: new Date() } })
      .returning({ id: communityRoles.id });
    return rows.length;
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError(NOT_ALLOWED);
    if (hasPgCode(error, "23503")) throw new UserFacingError("That community or group is gone.");
    throw error;
  }
}

// ── Portal (withService, after the signed student session) ──────────────────────────────────

export type StudentCommunityRoles = {
  /** The viewer's role when they can moderate here. */
  me: CommunityRole | null;
  /** Badges: contact id → role, for everyone with one here ("team": a team member who doesn't moderate). */
  roles: Record<string, CommunityRole | "team">;
};

export async function studentCommunityRoles(tx: UserTx, subAccountId: string, contactId: string, communityId: string): Promise<StudentCommunityRoles> {
  if (!uuid.safeParse(communityId).success) return { me: null, roles: {} };
  return (await one<StudentCommunityRoles>(tx, sql`app.student_community_roles(${subAccountId}::uuid, ${contactId}::uuid, ${communityId}::uuid)`)) ?? { me: null, roles: {} };
}

const GONE = "That's gone already, or you can't moderate it.";

export async function moderatorPin(tx: UserTx, subAccountId: string, contactId: string, postId: string, pinned: boolean) {
  if (!uuid.safeParse(postId).success || !(await one<boolean>(tx, sql`app.student_mod_pin(${subAccountId}::uuid, ${contactId}::uuid, ${postId}::uuid, ${pinned})`))) {
    throw new UserFacingError(GONE);
  }
}

/** Deletes a post as a moderator. Returns its image address ("" for none) so the caller removes a member's upload. */
export async function moderatorDeletePost(tx: UserTx, subAccountId: string, contactId: string, postId: string) {
  const image = uuid.safeParse(postId).success ? await one<string | null>(tx, sql`app.student_mod_delete_post(${subAccountId}::uuid, ${contactId}::uuid, ${postId}::uuid)`) : null;
  if (image === null) throw new UserFacingError(GONE);
  return image;
}

export async function moderatorDeleteComment(tx: UserTx, subAccountId: string, contactId: string, commentId: string) {
  if (!uuid.safeParse(commentId).success || !(await one<boolean>(tx, sql`app.student_mod_delete_comment(${subAccountId}::uuid, ${contactId}::uuid, ${commentId}::uuid)`))) {
    throw new UserFacingError(GONE);
  }
}

export async function moderatorClosePoll(tx: UserTx, subAccountId: string, contactId: string, postId: string, closed: boolean) {
  if (!uuid.safeParse(postId).success || !(await one<boolean>(tx, sql`app.student_mod_close_poll(${subAccountId}::uuid, ${contactId}::uuid, ${postId}::uuid, ${closed})`))) {
    throw new UserFacingError(GONE);
  }
}

type Author = { name: string; team: boolean; contact_id?: string };
export type ModeratorQueue = {
  posts: { id: string; channel: string; title: string | null; body: string; image_url: string | null; created_at: string; author: Author }[];
  requests: { id: string; questions: string[]; answers: string[]; created_at: string; author: Author }[];
};

/** Waiting posts and join requests for a moderator; null when the viewer can't moderate here. */
export async function moderatorQueue(tx: UserTx, subAccountId: string, contactId: string, communityId: string) {
  if (!uuid.safeParse(communityId).success) return null;
  return one<ModeratorQueue>(tx, sql`app.student_mod_queue(${subAccountId}::uuid, ${contactId}::uuid, ${communityId}::uuid)`);
}

/** Approves or declines a waiting post. A decline returns the image address ("" for none) to remove. */
export async function moderatorDecidePost(tx: UserTx, subAccountId: string, contactId: string, pendingId: string, approve: boolean) {
  let r: { ok: boolean; post_id?: string; image_url?: string } | null;
  try {
    r = uuid.safeParse(pendingId).success ? await one(tx, sql`app.student_mod_decide_post(${subAccountId}::uuid, ${contactId}::uuid, ${pendingId}::uuid, ${approve})`) : null;
  } catch (error) {
    if (hasPgCode(error, "22023")) throw new UserFacingError("The member can't post there any more (they left, or the channel is team only now). Decline it instead.");
    throw error;
  }
  if (!r) throw new UserFacingError("That post isn't waiting any more (it may have been approved, declined or deleted already).");
  return { postId: r.post_id ?? null, imageUrl: r.image_url ?? null };
}

export async function moderatorDecideJoin(tx: UserTx, subAccountId: string, contactId: string, requestId: string, approve: boolean) {
  if (!uuid.safeParse(requestId).success || !(await one<boolean>(tx, sql`app.student_mod_decide_join(${subAccountId}::uuid, ${contactId}::uuid, ${requestId}::uuid, ${approve})`))) {
    throw new UserFacingError("That request isn't waiting any more.");
  }
}
