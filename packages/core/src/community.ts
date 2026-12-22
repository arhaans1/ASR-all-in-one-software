import { communities, communityChannels, communityComments, communityJoinRequests, communityMembers, communityPollVotes, communityPostFollows, communityPosts, contacts, courses, products, profiles, type UserTx } from "@asr/db";
import { and, asc, desc, eq, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { assertSendingReady } from "./broadcasts";
import { deliverMessage, type QueuedMessage } from "./conversations";
import { postAsError, resolvePostAs } from "./community-authors";
import { parsePollOptions } from "./community-polls";
import { hasPgCode, isForeignKeyViolation, isPermissionDenied, isUniqueViolation, UserFacingError } from "./errors";
import { memberPortalUrl, portalOf } from "./portal-address";
import type { TransportFactory } from "./messaging-providers";
import { descNullsLast } from "./sql-order";

type Scope = { agencyId: string; subAccountId: string; userId: string };
const denied = (error: unknown): never => {
  if (isPermissionDenied(error)) throw new UserFacingError("Only admins can change the community settings.");
  throw error;
};
const name = z.string().trim().min(1, "Add a name").max(120);
const text = (max: number) => z.string().trim().min(1, "Write something").max(max);

// ── Staff ──────────────────────────────────────────────────────────────────────────────

/** The general community first, then groups in order. */
export async function listCommunities(tx: UserTx, subAccountId: string) {
  return tx
    .select({
      id: communities.id,
      name: communities.name,
      status: communities.status,
      kind: communities.kind,
      courseId: communities.courseId,
      coverImageUrl: communities.coverImageUrl,
      iconUrl: communities.iconUrl,
      memberChat: communities.memberChat,
      postApproval: communities.postApproval,
      /** The community (member portal) it's in (docs/MULTI-PORTAL.md). */
      portalId: communities.portalId,
      courseTitle: sql<string | null>`(select title from ${courses} co where co.id = communities.course_id)`,
      members: sql<number>`(select count(*)::int from ${communityMembers} m where m.community_id = communities.id and m.status = 'active' and m.source <> 'team')`,
      /** The team's own portal access (docs/COURSES.md "Team in the portal"): not members, but the portal counts them. */
      team: sql<number>`(select count(*)::int from ${communityMembers} m where m.community_id = communities.id and m.status = 'active' and m.source = 'team')`,
      posts: sql<number>`(select count(*)::int from ${communityPosts} p where p.community_id = communities.id)`,
    })
    .from(communities)
    // A team page for one portal (setPortalScope, docs/MULTI-PORTAL.md "In the CRM") lists that portal's; else all.
    .where(and(eq(communities.subAccountId, subAccountId), sql`app.in_portal(${communities.portalId})`))
    .orderBy(sql`(communities.kind = 'general') desc`, asc(communities.position), asc(communities.createdAt));
}

/**
 * Makes a portal's general community (the portal's Community tab) if it doesn't exist yet. `portalId`: which of the
 * account's portals (docs/MULTI-PORTAL.md); left out, its first. The first portal's is called "Community"; another
 * portal's takes that portal's name (the team can rename it). Runs as the signed-in admin (RLS); staff who can't
 * manage the community just see what's there.
 */
export async function ensureGeneralCommunity(tx: UserTx, scope: Omit<Scope, "userId"> & { portalId?: string }) {
  const portalId = scope.portalId ?? scope.subAccountId;
  const [existing] = await tx
    .select({ id: communities.id })
    .from(communities)
    .where(and(eq(communities.subAccountId, scope.subAccountId), eq(communities.portalId, portalId), eq(communities.kind, "general")));
  if (existing) return existing.id;
  try {
    return await tx.transaction(async (inner) => {
      const [row] = await inner.execute<{ id: string }>(sql`insert into public.communities (agency_id, sub_account_id, portal_id, name, kind, status)
        values (${scope.agencyId}, ${scope.subAccountId}, ${portalId},
          coalesce((select po.name from public.portals po where po.id = ${portalId} and po.id <> ${scope.subAccountId}), 'Community'), 'general', 'published')
        on conflict (portal_id) where kind = 'general' do nothing returning id`);
      if (!row) return null;
      const t = { agencyId: scope.agencyId, subAccountId: scope.subAccountId };
      await inner.insert(communityChannels).values([
        { ...t, communityId: row.id, name: "Announcements", position: 0, teamOnly: true },
        { ...t, communityId: row.id, name: "General", position: 1 },
        { ...t, communityId: row.id, name: "Wins", position: 2 },
      ]);
      return row.id;
    });
  } catch (error) {
    if (isPermissionDenied(error)) return null;
    throw error;
  }
}

/** Links a group to a course (its students join the group) or unlinks it (null; members stay). */
export async function linkGroupToCourse(tx: UserTx, subAccountId: string, groupId: string, courseId: string | null) {
  const [c] = await tx.select({ kind: communities.kind }).from(communities).where(and(eq(communities.subAccountId, subAccountId), eq(communities.id, groupId)));
  if (!c) throw new UserFacingError("Group not found.");
  if (c.kind === "general") throw new UserFacingError("The main community is open to everyone with access, so it can't belong to a course.");
  try {
    const rows = await tx
      .update(communities)
      // Tied to a course, a group comes with the course: nobody joins it on their own (docs/COMMUNITY.md "Joining groups").
      .set(courseId ? { courseId: z.uuid().parse(courseId), joinMode: "closed" } : { courseId: null })
      .where(and(eq(communities.subAccountId, subAccountId), eq(communities.id, groupId)))
      .returning({ id: communities.id });
    if (!rows.length) throw new UserFacingError("Only admins can change the community settings.");
    if (courseId) await tx.delete(communityJoinRequests).where(and(eq(communityJoinRequests.subAccountId, subAccountId), eq(communityJoinRequests.communityId, groupId)));
  } catch (error) {
    if (isUniqueViolation(error)) throw new UserFacingError("That course already has a group. Unlink it there first.");
    return denied(error);
  }
}

/** A discussion group for a course that doesn't have one (e.g. after unlinking). Its students join. */
export async function createCourseGroup(tx: UserTx, scope: Scope, courseId: string) {
  const [course] = await tx.select({ title: courses.title, cover: courses.coverImageUrl, portalId: courses.portalId }).from(courses).where(and(eq(courses.subAccountId, scope.subAccountId), eq(courses.id, courseId)));
  if (!course) throw new UserFacingError("Course not found.");
  await ensureGeneralCommunity(tx, { ...scope, portalId: course.portalId });
  try {
    const [{ n }] = (await tx.select({ n: sql<number>`coalesce(max(position), 0)::int + 1` }).from(communities).where(eq(communities.subAccountId, scope.subAccountId))) as [{ n: number }];
    const [row] = await tx
      .insert(communities)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, name: course.title.slice(0, 120), kind: "group", courseId, status: "published", coverImageUrl: course.cover, position: n, createdBy: scope.userId })
      .returning({ id: communities.id });
    await tx.insert(communityChannels).values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, communityId: row!.id, name: "Discussion", position: 0 });
    return row!.id;
  } catch (error) {
    if (isUniqueViolation(error)) throw new UserFacingError("This course already has a group.");
    return denied(error);
  }
}

export async function getCommunity(tx: UserTx, subAccountId: string, id: string) {
  const [c] = await tx.select().from(communities).where(and(eq(communities.subAccountId, subAccountId), eq(communities.id, id)));
  if (!c) return null;
  const channels = await tx.select().from(communityChannels).where(eq(communityChannels.communityId, id)).orderBy(asc(communityChannels.position), asc(communityChannels.createdAt));
  return { ...c, channels };
}

/** A group; `scope.portalId`: the portal (community) it goes in (docs/MULTI-PORTAL.md); left out, the account's first. */
export async function createCommunity(tx: UserTx, scope: Scope & { portalId?: string }, communityName: string) {
  try {
    const [row] = await tx
      .insert(communities)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, portalId: scope.portalId ?? scope.subAccountId, name: name.parse(communityName), createdBy: scope.userId })
      .returning({ id: communities.id });
    await tx.insert(communityChannels).values([
      { agencyId: scope.agencyId, subAccountId: scope.subAccountId, communityId: row!.id, name: "Announcements", position: 0, teamOnly: true },
      { agencyId: scope.agencyId, subAccountId: scope.subAccountId, communityId: row!.id, name: "General", position: 1 },
      { agencyId: scope.agencyId, subAccountId: scope.subAccountId, communityId: row!.id, name: "Wins", position: 2 },
    ]);
    return row!.id;
  } catch (error) {
    return denied(error);
  }
}

/** A banner image link: "" removes it. */
const coverUrl = z.string().trim().max(1000).refine((v) => v === "" || /^https:\/\/[^\s"<>]+$/.test(v), "Use a full https:// link for the banner");

/** A group icon link (docs/COMMUNITY.md "Group icon"): "" removes it. */
const iconUrl = z.string().trim().max(1000).refine((v) => v === "" || /^https:\/\/[^\s"<>]+$/.test(v), "Use a full https:// link for the icon");

export async function updateCommunity(
  tx: UserTx,
  subAccountId: string,
  id: string,
  input: { name: string; description: string; /** Left out keeps it (the page publishes with setCommunityStatus). */ status?: "draft" | "published"; /** Left out keeps it. */ coverImageUrl?: string; /** Left out keeps it. */ iconUrl?: string },
) {
  const cover = input.coverImageUrl === undefined ? undefined : coverUrl.parse(input.coverImageUrl) || null;
  const icon = input.iconUrl === undefined ? undefined : iconUrl.parse(input.iconUrl) || null;
  await tx
    .update(communities)
    .set({
      name: name.parse(input.name),
      description: input.description.trim().slice(0, 2000) || null,
      ...(input.status !== undefined ? { status: z.enum(["draft", "published"]).parse(input.status) } : {}),
      ...(cover !== undefined ? { coverImageUrl: cover } : {}),
      ...(icon !== undefined ? { iconUrl: icon } : {}),
    })
    .where(and(eq(communities.subAccountId, subAccountId), eq(communities.id, id)))
    .catch(denied);
}

/** Publishes a community or group (members see it in the portal) or takes it back to Draft. */
export async function setCommunityStatus(tx: UserTx, subAccountId: string, id: string, status: "draft" | "published") {
  const [row] = await tx
    .update(communities)
    .set({ status: z.enum(["draft", "published"]).parse(status) })
    .where(and(eq(communities.subAccountId, subAccountId), eq(communities.id, id)))
    .returning({ id: communities.id })
    .catch(denied);
  if (!row) throw new UserFacingError("Only admins can publish a community.");
}

export async function deleteCommunity(tx: UserTx, subAccountId: string, id: string) {
  const [c] = await tx.select({ kind: communities.kind }).from(communities).where(and(eq(communities.subAccountId, subAccountId), eq(communities.id, id)));
  if (c?.kind === "general") throw new UserFacingError("The main community can't be deleted. Set it to Draft to hide it from members.");
  await tx.delete(communities).where(and(eq(communities.subAccountId, subAccountId), eq(communities.id, id))).catch(denied);
}

/** One emoji (with its modifiers) before a channel's name, or "" for none (docs/COMMUNITY.md "Channels"). */
export const channelEmoji = z
  .string()
  .trim()
  .max(16, "Pick one emoji")
  .refine((v) => v === "" || (/^\p{Extended_Pictographic}/u.test(v) && [...new Intl.Segmenter().segment(v)].length === 1), "Pick one emoji");

export async function saveChannel(tx: UserTx, scope: Omit<Scope, "userId">, communityId: string, input: { id?: string; name: string; teamOnly: boolean; /** Left out keeps it; "" removes it. */ emoji?: string }) {
  const emoji = input.emoji === undefined ? undefined : channelEmoji.parse(input.emoji) || null;
  const values = { name: z.string().trim().min(1).max(60).parse(input.name), teamOnly: input.teamOnly, ...(emoji !== undefined ? { emoji } : {}) };
  if (input.id) {
    await tx.update(communityChannels).set(values).where(and(eq(communityChannels.subAccountId, scope.subAccountId), eq(communityChannels.id, input.id))).catch(denied);
  } else {
    const [{ n }] = (await tx.select({ n: sql<number>`coalesce(max(position), -1)::int + 1` }).from(communityChannels).where(eq(communityChannels.communityId, communityId))) as [{ n: number }];
    await tx.insert(communityChannels).values({ ...scope, communityId, position: n, ...values }).catch(denied);
  }
}

export async function deleteChannel(tx: UserTx, subAccountId: string, channelId: string) {
  await tx.delete(communityChannels).where(and(eq(communityChannels.subAccountId, subAccountId), eq(communityChannels.id, channelId))).catch(denied);
}

const authorName = sql<string>`case when ${communityPosts.authorUserId} is not null then coalesce((select full_name from ${profiles} where id = ${communityPosts.authorUserId}), 'Team')
  else coalesce((select nullif(trim(concat_ws(' ', first_name, last_name)), '') from ${contacts} where id = ${communityPosts.authorContactId}), 'Member') end`;

/**
 * The team's feed (RLS: the community module), a page at a time and sorted like the portal's (docs/COMMUNITY.md
 * "Sorting and older posts"): New (pinned first, newest), Active (pinned first, latest post or comment) or Top (most
 * likes, then comments). Up to `limit` posts (default 100) after `offset`.
 */
// A post's reactions and tags for the team's feed (RLS: the community module). The outer post by its table's name, as
// in activeAt below.
const postReactions = sql<{ emoji: string; n: number }[]>`coalesce((select json_agg(json_build_object('emoji', x.emoji, 'n', x.n) order by x.n desc, x.emoji)
  from (select r.emoji, count(*)::int as n from public.community_reactions r where r.post_id = "community_posts"."id" group by r.emoji) x), '[]'::json)`;
const postTags = sql<{ name: string; color: string | null }[]>`coalesce((select json_agg(json_build_object('name', t.name, 'color', t.color) order by t.position, t.name)
  from public.community_post_tags pt join public.community_tags t on t.id = pt.tag_id where pt.post_id = "community_posts"."id"), '[]'::json)`;

export async function listPosts(tx: UserTx, communityId: string, channelId?: string, view: { sort?: FeedSort; offset?: number; limit?: number } = {}) {
  const sort = view.sort ?? "new";
  // Qualified by hand: in a one-table select drizzle writes bare column names, which inside the subquery would be the comment's.
  const activeAt = sql<Date>`greatest("community_posts"."created_at", (select max(cc.created_at) from ${communityComments} cc where cc.post_id = "community_posts"."id"))`.mapWith((v: string | Date) => new Date(v));
  const order =
    sort === "top"
      ? [desc(communityPosts.likeCount), desc(communityPosts.commentCount)]
      : sort === "active"
        ? [descNullsLast(communityPosts.pinned), sql`${activeAt} desc`]
        : [descNullsLast(communityPosts.pinned)];
  return tx
    .select({
      id: communityPosts.id,
      channelId: communityPosts.channelId,
      title: communityPosts.title,
      body: communityPosts.body,
      imageUrl: communityPosts.imageUrl,
      pinned: communityPosts.pinned,
      commentCount: communityPosts.commentCount,
      likeCount: communityPosts.likeCount,
      /** Every reaction (like, love, celebrate...) by kind, most first; the heart alone is likeCount. */
      reactions: postReactions,
      /** The post's tags, in the community's order. */
      tags: postTags,
      broadcastId: communityPosts.broadcastId,
      pollOptions: communityPosts.pollOptions,
      pollClosedAt: communityPosts.pollClosedAt,
      /** Votes per answer (RLS: the community module), null without a poll. */
      pollCounts: sql<number[] | null>`case when ${communityPosts.pollOptions} is null then null else (select array_agg((select count(*)::int from ${communityPollVotes} v where v.post_id = ${communityPosts.id} and v.choice = i - 1) order by i) from generate_series(1, cardinality(${communityPosts.pollOptions})) i) end`,
      createdAt: communityPosts.createdAt,
      authorContactId: communityPosts.authorContactId,
      /** The team member who wrote it (for "Change author"), null for a member's post. */
      authorUserId: communityPosts.authorUserId,
      authorIsTeam: sql<boolean>`${communityPosts.authorUserId} is not null`,
      authorName,
      /** The latest post or comment time. */
      activeAt,
    })
    .from(communityPosts)
    .where(and(eq(communityPosts.communityId, communityId), channelId ? eq(communityPosts.channelId, channelId) : undefined))
    .orderBy(...order, descNullsLast(communityPosts.createdAt), desc(communityPosts.id))
    .offset(Math.min(Math.max(Math.trunc(view.offset ?? 0), 0), 10_000))
    .limit(Math.min(Math.max(Math.trunc(view.limit ?? 100), 1), 101));
}

export async function listComments(tx: UserTx, postId: string) {
  return tx
    .select({
      id: communityComments.id,
      /** A reply: the top-level comment it sits under (1153). */
      parentId: communityComments.parentId,
      body: communityComments.body,
      createdAt: communityComments.createdAt,
      /** Members' likes and when the author last edited it (1152, 1151). */
      likeCount: communityComments.likeCount,
      editedAt: communityComments.editedAt,
      authorUserId: communityComments.authorUserId,
      authorIsTeam: sql<boolean>`${communityComments.authorUserId} is not null`,
      authorName: sql<string>`case when ${communityComments.authorUserId} is not null then coalesce((select full_name from ${profiles} where id = ${communityComments.authorUserId}), 'Team')
        else coalesce((select nullif(trim(concat_ws(' ', first_name, last_name)), '') from ${contacts} where id = ${communityComments.authorContactId}), 'Member') end`,
    })
    .from(communityComments)
    .where(eq(communityComments.postId, postId))
    .orderBy(asc(communityComments.createdAt));
}

/** An image link for a post: empty means none; otherwise a plain https address (the Library's links are). */
export function postImageUrl(value: string | null | undefined): string | null {
  const url = (value ?? "").trim();
  if (!url) return null;
  if (url.length > 1000 || !/^https:\/\/[^\s"<>]+$/.test(url)) throw new UserFacingError("Pick the image from the Library, or paste a link that starts with https://.");
  return url;
}

/**
 * A team post. `postAs` (owners and admins only) writes it as someone else on the account's team
 * (docs/COMMUNITY.md "Post as and changing authors"); empty means the person themselves.
 */
export async function createTeamPost(tx: UserTx, scope: Scope, communityId: string, input: { channelId: string; title: string; body: string; imageUrl?: string | null; pollOptions?: string | null; postAs?: string | null }) {
  const imageUrl = postImageUrl(input.imageUrl);
  const pollOptions = parsePollOptions(input.pollOptions);
  const author = await resolvePostAs(tx, scope, input.postAs);
  try {
    const [row] = await tx
      .insert(communityPosts)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, communityId, channelId: input.channelId, authorUserId: author, title: input.title.trim().slice(0, 200) || null, body: text(10_000).parse(input.body), imageUrl, pollOptions })
      .returning({ id: communityPosts.id });
    return row!.id;
  } catch (error) {
    postAsError(error, author, scope.userId);
  }
}

/**
 * Emails a team post to the community's members (those with an email who haven't unsubscribed or
 * turned announcements off). It goes out as a broadcast, so it shows under Broadcasts with its
 * delivery counts. Admins only; once per post. Returns how many it goes to.
 */
export async function announcePost(tx: UserTx, subAccountId: string, postId: string, origin: string) {
  try {
    const n = await one<number>(tx, sql`app.community_announce(${postId}::uuid, ${origin})`);
    if (!n) throw new UserFacingError("No members to email yet (they need an email address and announcement emails switched on).");
    // Checked after the permission check so non-admins get the clearer message; a throw here rolls the broadcast back.
    await assertSendingReady(tx, subAccountId, "email");
    return n;
  } catch (error) {
    if (error instanceof UserFacingError) throw error;
    const cause = (error as { cause?: { code?: string; message?: string } }).cause;
    if (cause?.code === "42501") throw new UserFacingError("Only admins can email members.");
    if (cause?.code === "22023" && cause.message) throw new UserFacingError(cause.message.charAt(0).toUpperCase() + cause.message.slice(1) + ".");
    throw error;
  }
}

/** Products that give access to a community or group: directly, or through the group's course. */
export async function productsForCommunity(tx: UserTx, subAccountId: string, communityId: string) {
  const [c] = await tx.select({ courseId: communities.courseId, kind: communities.kind }).from(communities).where(and(eq(communities.subAccountId, subAccountId), eq(communities.id, communityId)));
  if (!c) return [];
  const rows = await tx
    .select({ id: products.id, name: products.name, status: products.status, communityId: products.communityId, courseId: products.courseId })
    .from(products)
    .where(and(eq(products.subAccountId, subAccountId), c.courseId ? sql`(${products.communityId} = ${communityId} or ${products.courseId} = ${c.courseId})` : eq(products.communityId, communityId)))
    .orderBy(asc(products.name));
  return rows.map((r) => ({ ...r, via: r.communityId === communityId ? ("direct" as const) : ("course" as const) }));
}

/** The latest posts and comments across every space, for moderating in one place. */
export async function recentCommunityActivity(tx: UserTx, subAccountId: string, limit = 15) {
  const author = (contactCol: unknown, userCol: unknown) =>
    sql<string>`case when ${userCol} is not null then coalesce((select full_name from ${profiles} where id = ${userCol}), 'Team')
      else coalesce((select nullif(trim(concat_ws(' ', first_name, last_name)), '') from ${contacts} where id = ${contactCol}), 'Member') end`;
  const posts = await tx
    .select({ id: communityPosts.id, communityId: communityPosts.communityId, community: communities.name, title: communityPosts.title, body: communityPosts.body, createdAt: communityPosts.createdAt, team: sql<boolean>`${communityPosts.authorUserId} is not null`, author: author(communityPosts.authorContactId, communityPosts.authorUserId) })
    .from(communityPosts)
    .innerJoin(communities, eq(communities.id, communityPosts.communityId))
    .where(and(eq(communityPosts.subAccountId, subAccountId), sql`app.in_portal(${communities.portalId})`))
    .orderBy(descNullsLast(communityPosts.createdAt))
    .limit(limit);
  const comments = await tx
    .select({ id: communityComments.id, postId: communityComments.postId, communityId: communityPosts.communityId, community: communities.name, body: communityComments.body, createdAt: communityComments.createdAt, team: sql<boolean>`${communityComments.authorUserId} is not null`, author: author(communityComments.authorContactId, communityComments.authorUserId) })
    .from(communityComments)
    .innerJoin(communityPosts, eq(communityPosts.id, communityComments.postId))
    .innerJoin(communities, eq(communities.id, communityPosts.communityId))
    .where(and(eq(communityComments.subAccountId, subAccountId), sql`app.in_portal(${communities.portalId})`))
    .orderBy(desc(communityComments.createdAt))
    .limit(limit);
  return [...posts.map((p) => ({ kind: "post" as const, postId: p.id, ...p })), ...comments.map((c) => ({ kind: "comment" as const, title: null, ...c }))]
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .slice(0, limit);
}

/**
 * Returns the new comment's id (for the reply email). `parentId` makes it a reply under that comment (same post).
 * `postAs` (owners and admins only) writes it as someone else on the account's team.
 */
export async function addTeamComment(tx: UserTx, scope: Scope, postId: string, body: string, parentId?: string | null, postAs?: string | null) {
  if (parentId && !uuid(parentId)) throw new UserFacingError("That comment isn't there any more.");
  const author = await resolvePostAs(tx, scope, postAs);
  const values = { agencyId: scope.agencyId, subAccountId: scope.subAccountId, postId, parentId: parentId || null, authorUserId: author, body: text(5000).parse(body) };
  try {
    const [row] = await tx.insert(communityComments).values(values).returning({ id: communityComments.id });
    return row!.id;
  } catch (error) {
    // The comment answered is gone, or on another post (the database's own check).
    if (parentId && (hasPgCode(error, "22023") || isForeignKeyViolation(error))) throw new UserFacingError("That comment isn't there any more.");
    postAsError(error, author, scope.userId);
  }
}

/**
 * Edits a post's title, text, image or channel (moderators, account admins, or the team member who wrote it; RLS).
 * Only what's passed changes; imageUrl "" or null removes the image. Returns the image address it replaced, if any,
 * so the caller can remove a member-uploaded file (removeCommunityImage).
 */
export async function updatePost(tx: UserTx, subAccountId: string, postId: string, input: { title?: string; body?: string; imageUrl?: string | null; channelId?: string }) {
  const [before] = await tx.select({ communityId: communityPosts.communityId, imageUrl: communityPosts.imageUrl }).from(communityPosts).where(and(eq(communityPosts.subAccountId, subAccountId), eq(communityPosts.id, postId)));
  if (!before) throw new UserFacingError("No post with that id (list_community_posts shows them).");
  if (input.channelId) {
    const [ch] = await tx.select({ id: communityChannels.id }).from(communityChannels).where(and(eq(communityChannels.communityId, before.communityId), eq(communityChannels.id, input.channelId)));
    if (!ch) throw new UserFacingError("That channel isn't in this post's community.");
  }
  const imageUrl = input.imageUrl === undefined ? undefined : postImageUrl(input.imageUrl);
  const set = {
    ...(input.title === undefined ? {} : { title: input.title.trim().slice(0, 200) || null }),
    ...(input.body === undefined ? {} : { body: text(10_000).parse(input.body) }),
    ...(imageUrl === undefined ? {} : { imageUrl }),
    ...(input.channelId ? { channelId: input.channelId } : {}),
  };
  if (!Object.keys(set).length) return null;
  const done = await tx.update(communityPosts).set(set).where(and(eq(communityPosts.subAccountId, subAccountId), eq(communityPosts.id, postId))).returning({ id: communityPosts.id });
  if (!done.length) throw new UserFacingError("Only moderators, account admins or the post's writer can edit it.");
  return imageUrl !== undefined && before.imageUrl && before.imageUrl !== imageUrl ? before.imageUrl : null;
}

export async function setPostPinned(tx: UserTx, subAccountId: string, postId: string, pinned: boolean) {
  const rows = await tx.update(communityPosts).set({ pinned }).where(and(eq(communityPosts.subAccountId, subAccountId), eq(communityPosts.id, postId))).returning({ id: communityPosts.id });
  if (!rows.length) throw new UserFacingError("Only admins can pin posts.");
}

/** Deletes a post (moderators, or the team member who wrote it). Returns the deleted post's image address, if any. */
export async function deletePost(tx: UserTx, subAccountId: string, postId: string) {
  const [row] = await tx.delete(communityPosts).where(and(eq(communityPosts.subAccountId, subAccountId), eq(communityPosts.id, postId))).returning({ imageUrl: communityPosts.imageUrl });
  return row?.imageUrl ?? null;
}

/** Removes a post's image and keeps the post. Returns the removed address, if any. */
export async function removePostImage(tx: UserTx, subAccountId: string, postId: string) {
  const [before] = await tx.select({ imageUrl: communityPosts.imageUrl }).from(communityPosts).where(and(eq(communityPosts.subAccountId, subAccountId), eq(communityPosts.id, postId)));
  if (!before?.imageUrl) return null;
  const done = await tx.update(communityPosts).set({ imageUrl: null }).where(and(eq(communityPosts.subAccountId, subAccountId), eq(communityPosts.id, postId))).returning({ id: communityPosts.id });
  if (!done.length) throw new UserFacingError("Only moderators can remove images from posts.");
  return before.imageUrl;
}

export async function deleteComment(tx: UserTx, subAccountId: string, commentId: string) {
  await tx.delete(communityComments).where(and(eq(communityComments.subAccountId, subAccountId), eq(communityComments.id, commentId)));
}

export async function listMembers(tx: UserTx, communityId: string) {
  return tx
    .select({
      id: communityMembers.id,
      contactId: communityMembers.contactId,
      status: communityMembers.status,
      source: communityMembers.source,
      joinedAt: communityMembers.joinedAt,
      name: sql<string>`coalesce(nullif(trim(concat_ws(' ', ${contacts.firstName}, ${contacts.lastName})), ''), ${contacts.email}, 'Contact')`,
      email: contacts.email,
      posts: sql<number>`(select count(*)::int from ${communityPosts} p where p.community_id = community_members.community_id and p.author_contact_id = community_members.contact_id)`,
      /** Moderator or admin, given by hand (docs/COMMUNITY.md "Roles and moderation"). */
      role: sql<string | null>`(select r.role from community_roles r where r.community_id = community_members.community_id and r.contact_id = community_members.contact_id)`,
      /** The invite link they joined by (docs/COURSES.md "Invite links"): its name, or "Invite link" when it has none. */
      invite: sql<string | null>`(select coalesce(i.label, 'Invite link') from community_invites i where i.id = community_members.invite_id)`,
    })
    .from(communityMembers)
    .innerJoin(contacts, eq(contacts.id, communityMembers.contactId))
    // The team's own access (docs/COURSES.md "Team in the portal") isn't a member.
    .where(and(eq(communityMembers.communityId, communityId), ne(communityMembers.source, "team")))
    .orderBy(desc(communityMembers.joinedAt))
    .limit(1000);
}

/** How many of the team can open this community in the portal (their own access, not members; the portal counts them). */
export async function communityTeamCount(tx: UserTx, communityId: string) {
  const [row] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(communityMembers)
    .where(and(eq(communityMembers.communityId, communityId), eq(communityMembers.status, "active"), eq(communityMembers.source, "team")));
  return row?.n ?? 0;
}

export async function addMemberByEmail(tx: UserTx, scope: Scope, communityId: string, input: { email: string; name?: string }) {
  const email = z.email("Enter a valid email").parse(input.email.trim().toLowerCase());
  let [contact] = await tx.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.subAccountId, scope.subAccountId), sql`lower(${contacts.email}) = ${email}`));
  if (!contact) {
    const [first, ...rest] = (input.name ?? "").trim().split(/\s+/);
    [contact] = await tx.insert(contacts).values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, email, firstName: first || null, lastName: rest.join(" ") || null, source: "Community" }).returning({ id: contacts.id });
  }
  await tx
    .insert(communityMembers)
    .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, communityId, contactId: contact!.id })
    .onConflictDoUpdate({
      target: [communityMembers.communityId, communityMembers.contactId],
      // Added by the team: it stays if the person leaves the team.
      set: { status: "active", source: sql`case when "community_members"."source" = 'team' then 'manual' else "community_members"."source" end` },
    });
  return contact!.id;
}

export async function setMemberStatus(tx: UserTx, subAccountId: string, memberId: string, status: "active" | "removed") {
  await tx.update(communityMembers).set({ status }).where(and(eq(communityMembers.subAccountId, subAccountId), eq(communityMembers.id, memberId)));
}

// ── Portal (withService, after the session check) ──────────────────────────────────────

type Author = { name: string; team: boolean; contact_id?: string };
export type FeedPost = { id: string; channel_id: string; title: string | null; body: string; image_url?: string | null; pinned: boolean; comment_count: number; like_count: number; created_at: string; edited_at?: string | null; /** With the "active" sort: the latest post or comment time (1156). */ active_at?: string | null; liked: boolean; mine: boolean; author: Author };
/** A channel as the portal's feed sees it (docs/COMMUNITY.md "Channels"; icon, rules and can_post from 1442). */
export type FeedChannel = {
  id: string;
  name: string;
  team_only: boolean;
  emoji?: string | null;
  icon?: string | null;
  description?: string | null;
  posting_rule?: "all" | "tier" | "team";
  read_only?: boolean;
  read_only_note?: string | null;
  /** This member may post here (team, read-only and tier rules applied). */
  can_post?: boolean;
  /** What opens the channel when the member can't read it yet (docs/COMMUNITY.md "Channel read locks"); null when open. */
  lock?: MemberChannelLock | null;
};
/** A channel the member can't read yet: the tiers that open it, or the points reward that does, and their points. */
export type MemberChannelLock = {
  mode: "tier" | "points_reward";
  tiers: { id: string; name: string }[] | null;
  reward: { id: string; name: string; min_points: number } | null;
  my_points: number;
};
export type PinnedChannelPost = { id: string; channel_id: string; title: string | null; body: string; image_url: string | null; created_at: string; author: Author };
export type CommunityFeed = { community: { id: string; name: string; description: string | null; cover_image_url?: string | null; icon_url?: string | null }; channels: FeedChannel[]; /** The selected channel's pinned post. */ pinned_post?: PinnedChannelPost | null; posts: FeedPost[]; /** The page shown (1156). */ sort?: FeedSort; offset?: number; has_more?: boolean };
export type CommunityPost = Omit<FeedPost, "comment_count"> & { community_id: string; /** Theirs, and editable here (1151). */ can_edit?: boolean; /** They get notified of new comments (1154). */ following?: boolean; comments: { id: string; /** A reply: the top-level comment it sits under (1153). */ parent_id?: string | null; body: string; created_at: string; edited_at?: string | null; mine: boolean; like_count?: number; liked?: boolean; author: Author }[] };

const one = async <T>(tx: UserTx, q: ReturnType<typeof sql>) => (await tx.execute<{ r: T }>(sql`select ${q} as r`))[0]?.r ?? null;
const uuid = (v: string) => /^[0-9a-f-]{36}$/i.test(v);

export type AccessOffer = {
  product_id: string;
  name: string;
  amount: number;
  currency: string;
  billing: "one_time" | "subscription" | "instalments";
  interval: "week" | "month" | "year" | null;
  interval_count: number | null;
  instalment_count: number | null;
  trial_days: number | null;
  /** The tier the product gives, when it's on sale through a tier. */
  tier?: string;
};
/** A channel in the portal's sidebar. */
export type SpaceChannel = { id: string; name: string; emoji: string | null; icon: string | null };
export type StudentSpace = {
  general: { id: string; name: string; description: string | null; icon_url?: string | null; access: boolean; members: number; channels?: SpaceChannel[] } | null;
  /** Locked groups set to hide aren't listed at all for members who can't open them (1442). */
  groups: { id: string; name: string; description: string | null; cover_image_url: string | null; icon_url?: string | null; course_id: string | null; members: number; access: boolean; locked_visibility?: "show" | "hide"; channels?: SpaceChannel[]; offers: AccessOffer[] }[];
  /** status: "draft" only for the team's own enrollment (docs/COURSES.md "Team in the portal"; shown with a Draft badge). */
  courses: { id: string; status?: "draft" | "published"; title: string; description: string | null; cover_image_url: string | null; access: boolean; group_id: string | null; lessons: number; completed: number; offers: AccessOffer[] }[];
  /** The member's own tier in the portal, if any (docs/COMMUNITY.md "Tiers"). */
  tier?: { id: string; name: string; label: string; color: string | null; icon: string | null; image_url: string | null; rank: number } | null;
};

/** The member portal's whole space: general community, all groups and all courses, locked or not. */
export async function studentSpace(tx: UserTx, sub: string, contactId: string) {
  return (await one<StudentSpace>(tx, sql`app.student_space(${sub}, ${contactId})`)) ?? { general: null, groups: [], courses: [] };
}

/** Makes the general community when a member opens the portal before the team has set one up. */
export async function ensurePortalCommunity(tx: UserTx, sub: string) {
  return one<string>(tx, sql`app.ensure_general_community(${sub})`);
}

export async function studentCommunities(tx: UserTx, sub: string, contactId: string) {
  return (await one<{ id: string; name: string; description: string | null; kind: "general" | "group"; course_id: string | null; members: number }[]>(tx, sql`app.student_communities(${sub}, ${contactId})`)) ?? [];
}
/** How members sort a feed (docs/COMMUNITY.md "Sorting and older posts"): newest, latest activity or most liked. */
export const FEED_SORTS = ["new", "active", "top"] as const;
export type FeedSort = (typeof FEED_SORTS)[number];
/** Posts on one page of a feed. */
export const FEED_PAGE_SIZE = 30;
/** A feed's sort and page from the address (?sort=…&page=…); anything unknown is the first page, newest first. */
export function feedView(sort: unknown, page: unknown): { sort: FeedSort; page: number } {
  const n = typeof page === "string" && /^\d{1,3}$/.test(page) ? Number(page) : 1;
  return { sort: FEED_SORTS.includes(sort as FeedSort) ? (sort as FeedSort) : "new", page: Math.min(Math.max(n, 1), 300) };
}
export async function communityFeed(tx: UserTx, sub: string, contactId: string, communityId: string, channelId: string | null, view: { sort?: FeedSort; page?: number } = {}) {
  if (!uuid(communityId) || (channelId && !uuid(channelId))) return null;
  const offset = (Math.max(view.page ?? 1, 1) - 1) * FEED_PAGE_SIZE;
  return one<CommunityFeed>(tx, sql`app.community_feed_page(${sub}, ${contactId}, ${communityId}, ${channelId}::uuid, ${view.sort ?? "new"}, ${offset}::int, ${FEED_PAGE_SIZE}::int)`);
}
export async function communityPost(tx: UserTx, sub: string, contactId: string, postId: string) {
  return uuid(postId) ? one<CommunityPost>(tx, sql`app.community_post(${sub}, ${contactId}, ${postId})`) : null;
}
/**
 * A channel's own rules refused a member's post or comment (app.check_channel_post, docs/COMMUNITY.md "Channels"):
 * read-only, team only or some tiers only. Rethrows anything else.
 */
export function channelRefused(error: unknown): never {
  if (hasPgCode(error, "22023")) {
    const e = error as { message?: string; cause?: { message?: string } };
    const msg = `${e?.message ?? ""} ${e?.cause?.message ?? ""}`;
    throw new UserFacingError(/read-only/.test(msg) ? "This channel is read-only." : "You can't post in this channel.");
  }
  throw error;
}
const refusedOk = <T>(p: Promise<T>) => p.catch(channelRefused);

/** A member's post, optionally with an image the server already stored (see community-images.ts). */
export async function createMemberPost(tx: UserTx, sub: string, contactId: string, input: { channelId: string; title: string; body: string; imageUrl?: string | null }) {
  const imageUrl = input.imageUrl || null;
  const body = imageUrl ? input.body.trim().slice(0, 10_000) : text(10_000).parse(input.body);
  const id = await refusedOk(one<string>(tx, sql`app.community_create_post(${sub}, ${contactId}, ${input.channelId}::uuid, ${input.title.slice(0, 200)}, ${body}, ${imageUrl}::text)`));
  if (!id) throw new UserFacingError("You can't post in this channel.");
  return id;
}

/** A member deletes their own post. Returns its image address ("" for none), or null if nothing was deleted. */
export async function deleteOwnPost(tx: UserTx, sub: string, contactId: string, postId: string) {
  return uuid(postId) ? one<string | null>(tx, sql`app.community_delete_own_post(${sub}, ${contactId}, ${postId}::uuid)`) : null;
}
/**
 * A member edits the title and text of their own post (the image stays). Refused in communities that check members'
 * posts first, since an edit would skip that check. Marks the post "edited" when something changed.
 */
export async function editOwnPost(tx: UserTx, sub: string, contactId: string, postId: string, input: { title: string; body: string; hasImage: boolean }) {
  const body = input.hasImage ? input.body.trim().slice(0, 10_000) : text(10_000).parse(input.body);
  const result = uuid(postId) ? await one<"saved" | "approval">(tx, sql`app.community_edit_own_post(${sub}, ${contactId}, ${postId}::uuid, ${input.title.slice(0, 200)}, ${body})`) : null;
  if (result === "approval") throw new UserFacingError("Posts here are checked by the team first, so they can't be edited. Delete it and post again instead.");
  if (!result) throw new UserFacingError("You can't edit this post.");
}
/** A member edits their own comment. Marks it "edited" when the text changed. */
export async function editOwnComment(tx: UserTx, sub: string, contactId: string, commentId: string, body: string) {
  const result = uuid(commentId) ? await one<"saved">(tx, sql`app.community_edit_own_comment(${sub}, ${contactId}, ${commentId}::uuid, ${text(5000).parse(body)})`) : null;
  if (!result) throw new UserFacingError("You can't edit this comment.");
}
export async function addMemberComment(tx: UserTx, sub: string, contactId: string, postId: string, body: string) {
  const id = await refusedOk(one<string>(tx, sql`app.community_add_comment(${sub}, ${contactId}, ${postId}::uuid, ${text(5000).parse(body)})`));
  if (!id) throw new UserFacingError("You can't comment here.");
  return id;
}
/** A member replies to a comment (one level: a reply to a reply goes under the same comment). Returns the reply's id. */
export async function replyMemberComment(tx: UserTx, sub: string, contactId: string, commentId: string, body: string) {
  const id = uuid(commentId) ? await refusedOk(one<string>(tx, sql`app.community_reply_comment(${sub}, ${contactId}, ${commentId}::uuid, ${text(5000).parse(body)})`)) : null;
  if (!id) throw new UserFacingError("You can't reply here.");
  return id;
}
/** A member follows a post (new comments come to their bell) or stops. Returns the new state; null when they can't see it. */
export async function followPost(tx: UserTx, sub: string, contactId: string, postId: string, follow: boolean) {
  return uuid(postId) ? one<boolean>(tx, sql`app.community_follow_post(${sub}, ${contactId}, ${postId}::uuid, ${follow})`) : null;
}
export async function toggleLike(tx: UserTx, sub: string, contactId: string, postId: string) {
  return one<boolean>(tx, sql`app.community_toggle_like(${sub}, ${contactId}, ${postId}::uuid)`);
}
/** A member likes a comment or takes the like back: true liked, false unliked, null when they can't see it. */
export async function toggleCommentLike(tx: UserTx, sub: string, contactId: string, commentId: string) {
  return uuid(commentId) ? one<boolean>(tx, sql`app.community_toggle_comment_like(${sub}, ${contactId}, ${commentId}::uuid)`) : null;
}
export async function deleteOwn(tx: UserTx, sub: string, contactId: string, kind: "post" | "comment", id: string) {
  return one<boolean>(tx, sql`app.community_delete_own(${sub}, ${contactId}, ${kind}, ${id}::uuid)`);
}

export async function getPost(tx: UserTx, subAccountId: string, postId: string) {
  const [post] = await tx.select().from(communityPosts).where(and(eq(communityPosts.subAccountId, subAccountId), eq(communityPosts.id, postId)));
  return post ?? null;
}

/**
 * How many members follow a post (docs/COMMUNITY.md "Following posts"): the author, everyone who chose Follow, and
 * everyone who commented and didn't choose Unfollow. Team (RLS).
 */
export async function postFollowerCount(tx: UserTx, postId: string) {
  const [row] = await tx.execute<{ n: number }>(sql`
    select count(*)::int as n from (
      select author_contact_id as contact_id from ${communityPosts} where id = ${postId} and author_contact_id is not null
      union
      select contact_id from ${communityPostFollows} where post_id = ${postId} and following
      union
      select c.author_contact_id from ${communityComments} c where c.post_id = ${postId} and c.author_contact_id is not null
        and not exists (select 1 from ${communityPostFollows} f where f.post_id = c.post_id and f.contact_id = c.author_contact_id)
    ) x`);
  return row?.n ?? 0;
}

// ── Points, levels, members, profiles ──────────────────────────────────────────────────

export { LEVEL_POINTS, POINTS_FOR, levelFor } from "./community-levels";

export type LeaderboardPeriod = "7d" | "30d" | "all";
export type Leaderboard = {
  period: LeaderboardPeriod;
  members: number;
  top: { contact_id: string; name: string; points: number; level: number; rank: number; me: boolean; /** Since 1497. */ avatar_url?: string | null }[];
  me: { points: number; level: number; period_points: number; rank: number | null };
  levels: { level: number; members: number }[];
};
export type MemberCard = { contact_id: string; name: string; points: number; level: number; bio: string | null; link: string | null; joined_at: string | null; me: boolean; /** The team's own portal access (contacts.team_user_id or source 'team'): the "Team" badge. */ team?: boolean };
export type StudentProfile = { name: string; full_name?: string; avatar_url?: string | null; headline?: string | null; bio: string | null; link: string | null; links?: string[]; location?: string | null; notify_replies: boolean; notify_announcements: boolean; notify_unlocks?: boolean; points: number; level: number };

export const leaderboardPeriod = (v: unknown): LeaderboardPeriod => (v === "7d" || v === "30d" ? v : v === "all" ? "all" : "30d");

export async function studentLeaderboard(tx: UserTx, sub: string, contactId: string, period: LeaderboardPeriod) {
  return one<Leaderboard>(tx, sql`app.student_leaderboard(${sub}, ${contactId}, ${period})`);
}

export async function studentMembers(tx: UserTx, sub: string, contactId: string, q: string | null) {
  return one<{ total: number; members: MemberCard[] }>(tx, sql`app.student_members(${sub}, ${contactId}, ${(q ?? "").slice(0, 60)}, 60)`);
}

/** The Members tab's chips, sort and one person's card (docs/COMMUNITY.md "Members tab", app.member_directory). */
export type DirectoryFilter = "all" | "admins" | "online";
export type DirectorySort = "recent" | "newest" | "name";
export type MemberRole = "owner" | "admin" | "moderator" | "team";
export type DirectoryMember = {
  contact_id: string;
  name: string;
  handle: string;
  role: MemberRole | null;
  team: boolean;
  points: number;
  level: number;
  /** One line under their name (1162). */
  headline?: string | null;
  bio: string | null;
  link: string | null;
  /** Their links (1162): up to 5 web addresses; older profiles have their one `link` here. */
  links?: string[];
  location: string | null;
  /** Their profile photo (1161), or null for their initials. */
  avatar_url?: string | null;
  joined_at: string | null;
  last_active: string | null;
  online: boolean;
  me: boolean;
};
/** A profile page (1161): the card plus the groups and courses shared with the viewer and their latest posts. */
export type MemberProfile = DirectoryMember & {
  communities: { id: string; name: string; kind: "general" | "group"; icon_url: string | null }[];
  courses: { id: string; title: string; cover_image_url: string | null }[];
  posts: {
    id: string;
    community_id: string;
    community_name: string | null;
    title: string | null;
    body: string;
    image_url: string | null;
    comment_count: number;
    like_count: number;
    created_at: string;
  }[];
  post_count: number;
  comment_count: number;
  likes_received: number;
};
export type MemberDirectory = {
  filter: DirectoryFilter;
  sort: DirectorySort;
  offset: number;
  limit: number;
  /** admins: owners, admins, moderators and the team ("Admins" chip); team: the same number, for older callers. */
  counts: { members: number; admins: number; team: number; online: number };
  total: number;
  members: DirectoryMember[];
  /** The main community, for the page's About card. */
  community: { id: string; name: string; description: string | null; cover_image_url: string | null } | null;
};
export const MEMBER_PAGE_SIZE = 30;
/** "team" (older links and callers) is the Admins chip. */
export const directoryFilter = (v: unknown): DirectoryFilter => (v === "admins" || v === "team" ? "admins" : v === "online" ? "online" : "all");
export const directorySort = (v: unknown): DirectorySort => (v === "newest" || v === "name" ? v : "recent");
type DirectoryQuery = { q?: string | null; filter?: DirectoryFilter; sort?: DirectorySort; limit?: number; offset?: number };
const dirArgs = (o: DirectoryQuery) => ({
  q: (o.q ?? "").trim().slice(0, 60),
  filter: directoryFilter(o.filter),
  sort: directorySort(o.sort),
  limit: Math.min(Math.max(Math.floor(o.limit ?? MEMBER_PAGE_SIZE), 1), 100),
  offset: Math.min(Math.max(Math.floor(o.offset ?? 0), 0), 100_000),
});

/** The portal's Members tab for a signed-in member (run withService after the signed session); null without access. */
export async function studentMemberDirectory(tx: UserTx, sub: string, contactId: string, o: DirectoryQuery = {}) {
  const a = dirArgs(o);
  return one<MemberDirectory>(tx, sql`app.student_member_directory(${sub}, ${contactId}, ${a.q}, ${a.filter}, ${a.sort}, ${a.limit}::int, ${a.offset}::int)`);
}

/** One person's profile page in the portal; null when they aren't on the Members tab. */
export async function studentMember(tx: UserTx, sub: string, contactId: string, memberId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(memberId)) return null;
  return one<MemberProfile>(tx, sql`app.student_member(${sub}, ${contactId}, ${memberId}::uuid)`);
}

/** The same profile for the team (MCP get_portal_member): every group, course and post of theirs. */
export async function teamMember(tx: UserTx, sub: string, memberId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(memberId)) return null;
  return one<MemberProfile>(tx, sql`app.team_member(${sub}, ${memberId}::uuid)`);
}

/**
 * Sets (or, with null, removes) the member's own photo, after the server stored it (community-images.ts). Returns the
 * photo it replaced, for the server to remove.
 */
export async function saveStudentAvatar(tx: UserTx, sub: string, contactId: string, url: string | null) {
  const r = await one<{ previous: string | null }>(tx, sql`app.student_save_avatar(${sub}, ${contactId}, ${url})`);
  if (!r) throw new UserFacingError("You don't have access to this community any more.");
  return r.previous;
}

/** The same directory for the team (MCP list_portal_members): people with Courses or Community in the account. */
export async function teamMemberDirectory(tx: UserTx, sub: string, o: DirectoryQuery = {}) {
  const a = dirArgs(o);
  return one<MemberDirectory>(tx, sql`app.team_member_directory(${sub}, ${a.q}, ${a.filter}, ${a.sort}, ${a.limit}::int, ${a.offset}::int)`);
}

/** Saves the member's location on My profile (one line, up to 80 characters; empty clears it). */
export async function saveStudentLocation(tx: UserTx, sub: string, contactId: string, location: string) {
  const v = location.replace(/\s+/g, " ").trim();
  if (v.length > 80) throw new UserFacingError("Keep your location under 80 characters");
  const ok = await one<boolean>(tx, sql`app.student_save_location(${sub}, ${contactId}, ${v})`);
  if (!ok) throw new UserFacingError("You don't have access to this community any more.");
}

export async function studentProfile(tx: UserTx, sub: string, contactId: string) {
  return one<StudentProfile>(tx, sql`app.student_profile(${sub}, ${contactId})`);
}

const profileInput = z.object({
  bio: z.string().trim().max(500, "Keep your bio under 500 characters"),
  link: z
    .string()
    .trim()
    .max(300)
    .transform((v) => (v && !/^https?:\/\//i.test(v) ? `https://${v}` : v))
    .refine((v) => !v || /^https?:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+(:\d{1,5})?([/?#]\S*)?$/i.test(v), "Enter a web address, like https://example.com"),
  notifyReplies: z.boolean(),
  notifyAnnouncements: z.boolean(),
});

/** Web addresses typed on My profile: "instagram.com/me" gets https://, anything else that isn't one is refused. */
export function normalizeProfileLink(v: string): string {
  const t = v.trim();
  if (!t) return "";
  const u = /^https?:\/\//i.test(t) ? t : `https://${t}`;
  if (u.length > 300 || !/^https?:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+(:\d{1,5})?([/?#]\S*)?$/i.test(u)) {
    throw new UserFacingError(`"${t.slice(0, 60)}" isn't a web address. Try one like https://example.com`);
  }
  return u;
}

export const PROFILE_LINKS_MAX = 5;

/**
 * Saves the member's headline (one line, up to 80 characters) and links (up to 5 web addresses, repeats dropped) on My
 * profile (docs/COMMUNITY.md "Members tab"). The first link is also their `link`.
 */
export async function saveStudentAbout(tx: UserTx, sub: string, contactId: string, input: { headline: string; links: string[] }) {
  const headline = input.headline.replace(/\s+/g, " ").trim();
  if (headline.length > 80) throw new UserFacingError("Keep your headline under 80 characters");
  const links = [...new Set(input.links.map(normalizeProfileLink).filter(Boolean))];
  if (links.length > PROFILE_LINKS_MAX) throw new UserFacingError(`Add up to ${PROFILE_LINKS_MAX} links`);
  const ok = await one<boolean>(tx, sql`app.student_save_about(${sub}, ${contactId}, ${headline}, ${JSON.stringify(links)}::jsonb)`);
  if (!ok) throw new UserFacingError("You don't have access to this community any more.");
  return { headline: headline || null, links };
}

export async function saveStudentProfile(tx: UserTx, sub: string, contactId: string, input: z.input<typeof profileInput>) {
  const d = profileInput.parse(input);
  const ok = await one<boolean>(tx, sql`app.student_save_profile(${sub}, ${contactId}, ${d.bio}, ${d.link}, ${d.notifyReplies}, ${d.notifyAnnouncements})`);
  if (!ok) throw new UserFacingError("You don't have access to this community any more.");
}

/**
 * Emails a member that someone replied to their post, or under their comment (run withService, after the comment is saved).
 * The database decides whether to send: not for their own comments, replies switched off, no access
 * any more, or another reply email in the last 30 minutes.
 */
export async function sendReplyNotice(tx: UserTx, commentId: string, origin: string, deps: { transport?: TransportFactory } = {}) {
  const n = await one<{ sub_account_id: string; contact_id: string; email: string; community_id: string; post_id: string; kind?: "comment" | "reply"; post: string; parent?: string | null; comment: string; by: string; business: string }>(
    tx,
    sql`app.community_reply_notice(${commentId}::uuid)`,
  );
  if (!n) return null;
  // The post's own portal (docs/MULTI-PORTAL.md).
  const portal = await memberPortalUrl(tx, (await portalOf(tx, { communityId: n.community_id })) ?? n.sub_account_id, origin);
  const reply = n.kind === "reply";
  const subject = reply ? `${n.by} replied to your comment` : `${n.by} replied to your post`;
  const what = reply ? `your comment "${(n.parent ?? "").trim()}" on "${n.post.trim()}"` : `your post "${n.post.trim()}"`;
  const body = `${n.by} replied to ${what}:\n\n${n.comment.trim()}\n\nRead and reply: ${portal}/community/${n.community_id}/p/${n.post_id}\n\nTo stop these emails, open your profile: ${portal}/account\n\n${n.business}`;
  const [row] = await tx.execute<{ id: string | null }>(sql`select app.queue_system_email(${n.sub_account_id}, ${n.contact_id}, ${subject}, ${body}) as id`);
  if (!row?.id) return null;
  const q: QueuedMessage = { messageId: row.id, subAccountId: n.sub_account_id, channel: "email", to: n.email, subject, body, portal: true };
  await deliverMessage(tx, q, deps);
  return row.id;
}

// ── In-portal notifications (docs/COMMUNITY.md "Notifications") ───────────────────────────────

export type StudentNotification = {
  kind: "comment" | "reply" | "follow" | "lesson_reply" | "team_post" | "event" | "mention" | "assignment" | "unlock";
  id: string;
  /** follow: how many new comments on the post (the latest is `by` and `text`). */
  count?: number;
  /** assignment: the review, "approved" or "changes". */
  status?: string;
  created_at: string;
  by?: string;
  title: string;
  text?: string;
  space?: string;
  community_id?: string;
  post_id?: string;
  course_id?: string;
  lesson_id?: string;
  starts_at?: string;
  /** unlock: the course's title (and module_id, the module that opened). */
  course?: string;
  module_id?: string;
};

/** The member's notifications from the last 30 days (newest 30) and how many are unread. Portal only (withService). */
export async function studentNotifications(tx: UserTx, sub: string, contactId: string): Promise<{ unread: number; seen_at: string | null; items: StudentNotification[] }> {
  const [row] = await tx.execute<{ n: { unread: number; seen_at: string | null; items: StudentNotification[] } }>(sql`select app.student_notifications(${sub}, ${contactId}) as n`);
  return row?.n ?? { unread: 0, seen_at: null, items: [] };
}

/** Marks everything up to now as seen. */
export async function markNotificationsRead(tx: UserTx, sub: string, contactId: string) {
  await tx.execute(sql`select app.student_mark_notifications_read(${sub}, ${contactId})`);
}

/** Where a notification leads in the portal; `base` is where the portal's pages live ("/learn/<account>", or "" on its domain). */
export function notificationHref(base: string, n: StudentNotification) {
  if ((n.kind === "comment" || n.kind === "reply" || n.kind === "follow" || n.kind === "team_post" || n.kind === "mention") && n.community_id && n.post_id) return `${base}/community/${n.community_id}/p/${n.post_id}`;
  if ((n.kind === "lesson_reply" || n.kind === "assignment") && n.course_id && n.lesson_id) return `${base}/c/${n.course_id}?l=${n.lesson_id}`;
  if (n.kind === "event") return `${base}/calendar`;
  if (n.kind === "unlock" && n.course_id) return `${base}/c/${n.course_id}`;
  return base || "/";
}
