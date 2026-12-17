import { channelRefused } from "./community";
import { communities, communityPendingPosts, contacts, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { hasPgCode, isPermissionDenied, UserFacingError } from "./errors";

// Post approval (docs/COMMUNITY.md "Post approval"): with it on, a member's new post waits in community_pending_posts
// until an admin or moderator approves it (app.community_approve_post moves it into community_posts) or declines it.

const one = async <T>(tx: UserTx, q: ReturnType<typeof sql>) => (await tx.execute<{ r: T }>(sql`select ${q} as r`))[0]?.r ?? null;
const text = (max: number) => z.string().trim().min(1, "Write something").max(max);

/** Turns approval on or off for one community or group (admins; RLS on communities). */
export async function setPostApproval(tx: UserTx, subAccountId: string, communityId: string, on: boolean) {
  let rows: { id: string }[];
  try {
    rows = await tx
      .update(communities)
      .set({ postApproval: on })
      .where(and(eq(communities.subAccountId, subAccountId), eq(communities.id, communityId)))
      .returning({ id: communities.id });
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only admins can change the community settings.");
    throw error;
  }
  if (!rows.length) throw new UserFacingError("Only admins can change the community settings.");
}

/** Posts waiting in a community, oldest first (RLS: the community module). */
export async function listPendingPosts(tx: UserTx, subAccountId: string, communityId: string) {
  return tx
    .select({
      id: communityPendingPosts.id,
      channelId: communityPendingPosts.channelId,
      title: communityPendingPosts.title,
      body: communityPendingPosts.body,
      imageUrl: communityPendingPosts.imageUrl,
      createdAt: communityPendingPosts.createdAt,
      authorContactId: communityPendingPosts.authorContactId,
      authorName: sql<string>`coalesce((select nullif(trim(concat_ws(' ', first_name, last_name)), '') from ${contacts} where id = ${communityPendingPosts.authorContactId}), 'Member')`,
    })
    .from(communityPendingPosts)
    .where(and(eq(communityPendingPosts.subAccountId, subAccountId), eq(communityPendingPosts.communityId, communityId)))
    .orderBy(communityPendingPosts.createdAt)
    .limit(200);
}

const GONE = "That post isn't waiting any more (it may have been approved, declined or deleted already).";

/** Approves a waiting post: it goes up in the feed as the member's post. Returns the new post's id. */
export async function approvePendingPost(tx: UserTx, subAccountId: string, id: string) {
  let postId: string | null;
  try {
    postId = await one<string | null>(tx, sql`app.community_approve_post(${subAccountId}::uuid, ${id}::uuid)`);
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only admins and moderators can approve posts.");
    if (hasPgCode(error, "22023")) throw new UserFacingError("The member can't post there any more (they left, or the channel is team only now). Decline it instead.");
    throw error;
  }
  if (!postId) throw new UserFacingError(GONE);
  return postId;
}

/** Declines (deletes) a waiting post. Returns its image address ("" for none) so the caller can remove the file. */
export async function declinePendingPost(tx: UserTx, subAccountId: string, id: string) {
  const rows = await tx
    .delete(communityPendingPosts)
    .where(and(eq(communityPendingPosts.subAccountId, subAccountId), eq(communityPendingPosts.id, id)))
    .returning({ imageUrl: communityPendingPosts.imageUrl });
  if (!rows.length) {
    const [still] = await tx.select({ id: communityPendingPosts.id }).from(communityPendingPosts).where(and(eq(communityPendingPosts.subAccountId, subAccountId), eq(communityPendingPosts.id, id)));
    throw new UserFacingError(still ? "Only admins and moderators can decline posts." : GONE);
  }
  return rows[0]!.imageUrl ?? "";
}

// ── Portal (withService, after the signed student session) ──────────────────────────────────

export type StudentPendingPost = { id: string; channel_id: string; channel: string; title: string | null; body: string; image_url: string | null; created_at: string };

/** Whether the space checks posts first, and the member's own waiting posts there. */
export async function studentPendingPosts(tx: UserTx, subAccountId: string, contactId: string, communityId: string) {
  return (await one<{ approval: boolean; posts: StudentPendingPost[] } | null>(tx, sql`app.student_pending_posts(${subAccountId}::uuid, ${contactId}::uuid, ${communityId}::uuid)`)) ?? { approval: false, posts: [] };
}

/** A member deletes their own waiting post. Returns its image address ("" for none), or null if nothing was deleted. */
export async function deleteOwnPendingPost(tx: UserTx, subAccountId: string, contactId: string, id: string) {
  return one<string | null>(tx, sql`app.community_delete_own_pending(${subAccountId}::uuid, ${contactId}::uuid, ${id}::uuid)`);
}

/** A member's post (optionally with an image the server already stored): posted now, or waiting for approval. */
export async function submitMemberPost(tx: UserTx, subAccountId: string, contactId: string, input: { channelId: string; title: string; body: string; imageUrl?: string | null }) {
  const imageUrl = input.imageUrl || null;
  const body = imageUrl ? input.body.trim().slice(0, 10_000) : text(10_000).parse(input.body);
  let result: { id: string; pending: boolean } | null;
  try {
    result = await one<{ id: string; pending: boolean } | null>(
      tx,
      sql`app.community_submit_post(${subAccountId}::uuid, ${contactId}::uuid, ${input.channelId}::uuid, ${input.title.slice(0, 200)}, ${body}, ${imageUrl}::text)`,
    );
  } catch (error) {
    if (hasPgCode(error, "54000")) throw new UserFacingError("You have 20 posts waiting for approval here. Please wait until the team has checked them.");
    channelRefused(error);
  }
  if (!result) throw new UserFacingError("You can't post in this channel.");
  return result;
}
