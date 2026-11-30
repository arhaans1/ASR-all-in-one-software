import { communities, communityChannels, communityComments, communityMembers, communityPosts, contacts, profiles, type UserTx } from "@asr/db";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { isPermissionDenied, UserFacingError } from "./errors";

type Scope = { agencyId: string; subAccountId: string; userId: string };
const denied = (error: unknown): never => {
  if (isPermissionDenied(error)) throw new UserFacingError("Only admins can change the community settings.");
  throw error;
};
const name = z.string().trim().min(1, "Add a name").max(120);
const text = (max: number) => z.string().trim().min(1, "Write something").max(max);

// ── Staff ──────────────────────────────────────────────────────────────────────────────

export async function listCommunities(tx: UserTx, subAccountId: string) {
  return tx
    .select({
      id: communities.id,
      name: communities.name,
      status: communities.status,
      members: sql<number>`(select count(*)::int from ${communityMembers} m where m.community_id = communities.id and m.status = 'active')`,
      posts: sql<number>`(select count(*)::int from ${communityPosts} p where p.community_id = communities.id)`,
    })
    .from(communities)
    .where(eq(communities.subAccountId, subAccountId))
    .orderBy(asc(communities.createdAt));
}

export async function getCommunity(tx: UserTx, subAccountId: string, id: string) {
  const [c] = await tx.select().from(communities).where(and(eq(communities.subAccountId, subAccountId), eq(communities.id, id)));
  if (!c) return null;
  const channels = await tx.select().from(communityChannels).where(eq(communityChannels.communityId, id)).orderBy(asc(communityChannels.position), asc(communityChannels.createdAt));
  return { ...c, channels };
}

export async function createCommunity(tx: UserTx, scope: Scope, communityName: string) {
  try {
    const [row] = await tx.insert(communities).values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, name: name.parse(communityName), createdBy: scope.userId }).returning({ id: communities.id });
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

export async function updateCommunity(tx: UserTx, subAccountId: string, id: string, input: { name: string; description: string; status: "draft" | "published" }) {
  await tx
    .update(communities)
    .set({ name: name.parse(input.name), description: input.description.trim().slice(0, 2000) || null, status: z.enum(["draft", "published"]).parse(input.status) })
    .where(and(eq(communities.subAccountId, subAccountId), eq(communities.id, id)))
    .catch(denied);
}

export async function deleteCommunity(tx: UserTx, subAccountId: string, id: string) {
  await tx.delete(communities).where(and(eq(communities.subAccountId, subAccountId), eq(communities.id, id))).catch(denied);
}

export async function saveChannel(tx: UserTx, scope: Omit<Scope, "userId">, communityId: string, input: { id?: string; name: string; teamOnly: boolean }) {
  const values = { name: z.string().trim().min(1).max(60).parse(input.name), teamOnly: input.teamOnly };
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

export async function listPosts(tx: UserTx, communityId: string, channelId?: string) {
  return tx
    .select({
      id: communityPosts.id,
      channelId: communityPosts.channelId,
      title: communityPosts.title,
      body: communityPosts.body,
      pinned: communityPosts.pinned,
      commentCount: communityPosts.commentCount,
      likeCount: communityPosts.likeCount,
      createdAt: communityPosts.createdAt,
      authorContactId: communityPosts.authorContactId,
      authorIsTeam: sql<boolean>`${communityPosts.authorUserId} is not null`,
      authorName,
    })
    .from(communityPosts)
    .where(and(eq(communityPosts.communityId, communityId), channelId ? eq(communityPosts.channelId, channelId) : undefined))
    .orderBy(desc(communityPosts.pinned), desc(communityPosts.createdAt))
    .limit(100);
}

export async function listComments(tx: UserTx, postId: string) {
  return tx
    .select({
      id: communityComments.id,
      body: communityComments.body,
      createdAt: communityComments.createdAt,
      authorIsTeam: sql<boolean>`${communityComments.authorUserId} is not null`,
      authorName: sql<string>`case when ${communityComments.authorUserId} is not null then coalesce((select full_name from ${profiles} where id = ${communityComments.authorUserId}), 'Team')
        else coalesce((select nullif(trim(concat_ws(' ', first_name, last_name)), '') from ${contacts} where id = ${communityComments.authorContactId}), 'Member') end`,
    })
    .from(communityComments)
    .where(eq(communityComments.postId, postId))
    .orderBy(asc(communityComments.createdAt));
}

export async function createTeamPost(tx: UserTx, scope: Scope, communityId: string, input: { channelId: string; title: string; body: string }) {
  await tx.insert(communityPosts).values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, communityId, channelId: input.channelId, authorUserId: scope.userId, title: input.title.trim().slice(0, 200) || null, body: text(10_000).parse(input.body) });
}

export async function addTeamComment(tx: UserTx, scope: Scope, postId: string, body: string) {
  await tx.insert(communityComments).values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, postId, authorUserId: scope.userId, body: text(5000).parse(body) });
}

export async function setPostPinned(tx: UserTx, subAccountId: string, postId: string, pinned: boolean) {
  const rows = await tx.update(communityPosts).set({ pinned }).where(and(eq(communityPosts.subAccountId, subAccountId), eq(communityPosts.id, postId))).returning({ id: communityPosts.id });
  if (!rows.length) throw new UserFacingError("Only admins can pin posts.");
}

export async function deletePost(tx: UserTx, subAccountId: string, postId: string) {
  await tx.delete(communityPosts).where(and(eq(communityPosts.subAccountId, subAccountId), eq(communityPosts.id, postId)));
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
      posts: sql<number>`(select count(*)::int from ${communityPosts} p where p.community_id = ${communityMembers.communityId} and p.author_contact_id = ${communityMembers.contactId})`,
    })
    .from(communityMembers)
    .innerJoin(contacts, eq(contacts.id, communityMembers.contactId))
    .where(eq(communityMembers.communityId, communityId))
    .orderBy(desc(communityMembers.joinedAt))
    .limit(1000);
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
    .onConflictDoUpdate({ target: [communityMembers.communityId, communityMembers.contactId], set: { status: "active" } });
  return contact!.id;
}

export async function setMemberStatus(tx: UserTx, subAccountId: string, memberId: string, status: "active" | "removed") {
  await tx.update(communityMembers).set({ status }).where(and(eq(communityMembers.subAccountId, subAccountId), eq(communityMembers.id, memberId)));
}

// ── Portal (withService, after the session check) ──────────────────────────────────────

type Author = { name: string; team: boolean; contact_id?: string };
export type FeedPost = { id: string; channel_id: string; title: string | null; body: string; pinned: boolean; comment_count: number; like_count: number; created_at: string; liked: boolean; mine: boolean; author: Author };
export type CommunityFeed = { community: { id: string; name: string; description: string | null }; channels: { id: string; name: string; team_only: boolean }[]; posts: FeedPost[] };
export type CommunityPost = Omit<FeedPost, "comment_count"> & { community_id: string; comments: { id: string; body: string; created_at: string; mine: boolean; author: Author }[] };

const one = async <T>(tx: UserTx, q: ReturnType<typeof sql>) => (await tx.execute<{ r: T }>(sql`select ${q} as r`))[0]?.r ?? null;
const uuid = (v: string) => /^[0-9a-f-]{36}$/i.test(v);

export async function studentCommunities(tx: UserTx, sub: string, contactId: string) {
  return (await one<{ id: string; name: string; description: string | null; members: number }[]>(tx, sql`app.student_communities(${sub}, ${contactId})`)) ?? [];
}
export async function communityFeed(tx: UserTx, sub: string, contactId: string, communityId: string, channelId: string | null) {
  if (!uuid(communityId) || (channelId && !uuid(channelId))) return null;
  return one<CommunityFeed>(tx, sql`app.community_feed(${sub}, ${contactId}, ${communityId}, ${channelId}::uuid, 50)`);
}
export async function communityPost(tx: UserTx, sub: string, contactId: string, postId: string) {
  return uuid(postId) ? one<CommunityPost>(tx, sql`app.community_post(${sub}, ${contactId}, ${postId})`) : null;
}
export async function createMemberPost(tx: UserTx, sub: string, contactId: string, input: { channelId: string; title: string; body: string }) {
  const body = text(10_000).parse(input.body);
  const id = await one<string>(tx, sql`app.community_create_post(${sub}, ${contactId}, ${input.channelId}::uuid, ${input.title.slice(0, 200)}, ${body})`);
  if (!id) throw new UserFacingError("You can't post in this channel.");
  return id;
}
export async function addMemberComment(tx: UserTx, sub: string, contactId: string, postId: string, body: string) {
  const id = await one<string>(tx, sql`app.community_add_comment(${sub}, ${contactId}, ${postId}::uuid, ${text(5000).parse(body)})`);
  if (!id) throw new UserFacingError("You can't comment here.");
}
export async function toggleLike(tx: UserTx, sub: string, contactId: string, postId: string) {
  return one<boolean>(tx, sql`app.community_toggle_like(${sub}, ${contactId}, ${postId}::uuid)`);
}
export async function deleteOwn(tx: UserTx, sub: string, contactId: string, kind: "post" | "comment", id: string) {
  return one<boolean>(tx, sql`app.community_delete_own(${sub}, ${contactId}, ${kind}, ${id}::uuid)`);
}

export async function getPost(tx: UserTx, subAccountId: string, postId: string) {
  const [post] = await tx.select().from(communityPosts).where(and(eq(communityPosts.subAccountId, subAccountId), eq(communityPosts.id, postId)));
  return post ?? null;
}
