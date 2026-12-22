import { communityComments, communityPosts, communityScheduledPosts, memberships, profiles, roles, type UserTx } from "@asr/db";
import { and, eq, gt, sql } from "drizzle-orm";
import { hasPgCode, isPermissionDenied, UserFacingError } from "./errors";
import { listAccountPeople } from "./permissions";

// "Post as" and "Change author" (docs/COMMUNITY.md "Post as and changing authors"). Owners and admins
// (app.can_manage_sub_account, with Community) write team posts, scheduled posts and comments as anyone on the
// account's team, and move one item or everything a person wrote to someone else. The database enforces all of it
// (1496: insert policies, app.community_change_author, app.community_transfer_posts); every change is in the activity log.

export type AuthorKind = "post" | "comment" | "scheduled";
export const AUTHOR_KINDS = ["post", "comment", "scheduled"] as const;

export type TeamAuthor = { userId: string; name: string; isMe: boolean };

/** Whether the signed-in person may post as someone else here (owners and admins with Community). */
export async function canPostAs(tx: UserTx, subAccountId: string): Promise<boolean> {
  const [row] = await tx.execute<{ ok: boolean }>(sql`select app.has_module(${subAccountId}::uuid, 'community') and app.can_manage_sub_account(${subAccountId}::uuid) as ok`);
  return !!row?.ok;
}

/** The account's team (its own people and agency-wide staff), for "Post as" and "Change author" pickers; the person first. */
export async function communityTeamAuthors(tx: UserTx, subAccountId: string): Promise<TeamAuthor[]> {
  const [who] = await tx.execute<{ agency_id: string; me: string | null }>(sql`select s.agency_id, auth.uid() as me from public.sub_accounts s where s.id = ${subAccountId}::uuid`);
  if (!who) return [];
  const people = await listAccountPeople(tx, who.agency_id, subAccountId);
  const list = people.map((p) => ({ userId: p.userId, name: p.name, isMe: p.userId === who.me }));
  return [...list.filter((p) => p.isMe), ...list.filter((p) => !p.isMe)];
}

/** The team to pick from, for owners and admins only (null for everyone else: they post as themselves). */
export async function postAsChoices(tx: UserTx, subAccountId: string): Promise<TeamAuthor[] | null> {
  return (await canPostAs(tx, subAccountId)) ? communityTeamAuthors(tx, subAccountId) : null;
}

/**
 * The author to write as: the person themselves unless `postAs` names someone else. Someone else needs owner or admin
 * rights here (checked again by the database's insert policy); returns their id.
 */
export async function resolvePostAs(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, postAs: string | null | undefined): Promise<string> {
  const who = (postAs ?? "").trim();
  if (!who || who === scope.userId) return scope.userId;
  if (!/^[0-9a-f-]{36}$/i.test(who)) throw new UserFacingError("Pick someone on this account's team to post as.");
  if (!(await canPostAs(tx, scope.subAccountId))) throw new UserFacingError("Only owners and admins can post as someone else.");
  const [row] = await tx.execute<{ ok: boolean }>(sql`select app.community_can_post_as(${scope.agencyId}::uuid, ${scope.subAccountId}::uuid, ${who}::uuid) as ok`);
  if (!row?.ok) throw new UserFacingError("That person isn't on this account's team (list_community_team_members shows who is).");
  return who;
}

/** A refused write as someone else, in words. */
export function postAsError(error: unknown, author: string, userId: string): never {
  if (author !== userId && isPermissionDenied(error)) throw new UserFacingError("Only owners and admins can post as someone else, and only as someone on this account's team.");
  throw error;
}

function authorProblem(error: unknown): never {
  if (isPermissionDenied(error)) throw new UserFacingError("Only owners and admins can change who a post is by.");
  if (hasPgCode(error, "P0002")) throw new UserFacingError("That post, comment or scheduled post isn't there any more.");
  if (hasPgCode(error, "22023")) {
    const e = error as { message?: string; cause?: { message?: string } };
    const msg = e.cause?.message ?? e.message ?? "";
    if (msg.includes("team member")) throw new UserFacingError("Pick two different team members.");
    if (msg.includes("only posts written by the team")) throw new UserFacingError("Only posts and comments written by the team can change author; a member's stays theirs.");
    throw new UserFacingError("That person isn't on this account's team.");
  }
  throw error;
}

/**
 * Changes who wrote one team post, comment / reply or scheduled post. Only the author changes (text, images, date,
 * pin, likes, comments and schedule stay); nobody is notified and no points move. Returns whether it changed.
 */
export async function changeCommunityAuthor(tx: UserTx, subAccountId: string, kind: AuthorKind, id: string, toUserId: string) {
  if (!AUTHOR_KINDS.includes(kind)) throw new UserFacingError("Pick a post, comment or scheduled post.");
  if (!/^[0-9a-f-]{36}$/i.test(id) || !/^[0-9a-f-]{36}$/i.test(toUserId)) throw new UserFacingError("Pick someone on this account's team.");
  try {
    const [row] = await tx.execute<{ r: { changed: boolean; from_user_id: string | null; to_user_id: string } }>(
      sql`select app.community_change_author(${subAccountId}::uuid, ${kind}, ${id}::uuid, ${toUserId}::uuid) as r`,
    );
    return { changed: !!row?.r.changed, fromUserId: row?.r.from_user_id ?? null, toUserId };
  } catch (error) {
    authorProblem(error);
  }
}

export type TransferCounts = { posts: number; replies: number; scheduled: number; moved: boolean };

/**
 * Everything one team member wrote (team posts, comments and replies, scheduled posts), in the whole account or one
 * community, moved to another team member. With `preview` it only counts, exactly what a move would take now.
 */
export async function transferCommunityPosts(
  tx: UserTx,
  subAccountId: string,
  input: { fromUserId: string; toUserId: string; communityId?: string | null; preview: boolean },
): Promise<TransferCounts> {
  const uuid = /^[0-9a-f-]{36}$/i;
  if (!uuid.test(input.fromUserId) || !uuid.test(input.toUserId)) throw new UserFacingError("Pick who the posts are from and who they go to.");
  if (input.communityId && !uuid.test(input.communityId)) throw new UserFacingError("That community isn't in this account.");
  try {
    const [row] = await tx.execute<{ r: TransferCounts }>(
      sql`select app.community_transfer_posts(${subAccountId}::uuid, ${input.fromUserId}::uuid, ${input.toUserId}::uuid, ${input.communityId ?? null}::uuid, ${input.preview}) as r`,
    );
    return row!.r;
  } catch (error) {
    if (hasPgCode(error, "P0002")) throw new UserFacingError("That community isn't in this account.");
    authorProblem(error);
  }
}

/** "3 posts, 1 comment or reply and 2 scheduled posts". */
export function transferSummary(c: Pick<TransferCounts, "posts" | "replies" | "scheduled">) {
  const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  return `${n(c.posts, "post", "posts")}, ${n(c.replies, "comment or reply", "comments and replies")} and ${n(c.scheduled, "scheduled post", "scheduled posts")}`;
}

/**
 * People who wrote team posts, comments or scheduled posts in the account (also people who have left the team),
 * with how many, for Transfer posts' "From" list.
 */
export async function communityTeamWriters(tx: UserTx, subAccountId: string): Promise<{ userId: string; name: string; count: number }[]> {
  const rows = await tx.execute<{ user_id: string; name: string | null; n: number }>(sql`
    with w as (
      select ${communityPosts.authorUserId} as u from ${communityPosts} where ${communityPosts.subAccountId} = ${subAccountId}::uuid and ${communityPosts.authorUserId} is not null
      union all select ${communityComments.authorUserId} from ${communityComments} where ${communityComments.subAccountId} = ${subAccountId}::uuid and ${communityComments.authorUserId} is not null
      union all select ${communityScheduledPosts.authorUserId} from ${communityScheduledPosts} where ${communityScheduledPosts.subAccountId} = ${subAccountId}::uuid
    )
    select w.u as user_id, coalesce(nullif(btrim(p.full_name), ''), p.email) as name, count(*)::int as n
    from w left join ${profiles} p on p.id = w.u group by w.u, p.full_name, p.email order by 3 desc`);
  return rows.map((r) => ({ userId: r.user_id, name: r.name || "Unnamed", count: r.n }));
}

/**
 * Account owners added in the last 30 days, for the "Move posts written by your team to …?" prompt (owners and
 * admins; RLS shows memberships to those who manage the team).
 */
export async function recentNewOwners(tx: UserTx, subAccountId: string, days = 30) {
  const scope = { subAccountId };
  const rows = await tx
    .select({ membershipId: memberships.id, userId: memberships.userId, name: sql<string>`coalesce(nullif(btrim(${profiles.fullName}), ''), ${profiles.email}, 'the new owner')`, since: memberships.createdAt })
    .from(memberships)
    .innerJoin(roles, eq(roles.id, memberships.roleId))
    .innerJoin(profiles, eq(profiles.id, memberships.userId))
    .where(
      and(
        eq(memberships.subAccountId, scope.subAccountId),
        eq(memberships.status, "active"),
        eq(roles.key, "sub_owner"),
        gt(memberships.createdAt, sql`now() - make_interval(days => ${days})`),
      ),
    );
  if (!rows.length) return [];
  // Only worth asking when someone else on the team has written something.
  const writers = await communityTeamWriters(tx, scope.subAccountId);
  return rows.filter((o) => writers.some((w) => w.userId !== o.userId));
}

/** A post's author's name, as the team sees it ("Team" / "Member" when unknown). */
export async function postAuthorName(tx: UserTx, post: { authorUserId: string | null; authorContactId: string | null }): Promise<string> {
  if (post.authorUserId) {
    const [p] = await tx.select({ name: profiles.fullName }).from(profiles).where(eq(profiles.id, post.authorUserId));
    return p?.name?.trim() || "Team";
  }
  if (!post.authorContactId) return "Member";
  const [c] = await tx.execute<{ name: string | null }>(sql`select nullif(trim(concat_ws(' ', first_name, last_name)), '') as name from public.contacts where id = ${post.authorContactId}::uuid`);
  return c?.name || "Member";
}
