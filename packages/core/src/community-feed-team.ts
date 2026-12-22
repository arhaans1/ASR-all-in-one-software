import { communities, communityComments, communityPollSettings, communityPostLinks, communityPostMedia, communityPosts, communityPostTags, communityTags, type UserTx } from "@asr/db";
import { and, asc, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { createTeamPost } from "./community";
import { POST_MAX_IMAGES } from "./community-feed";
import type { LinkPreview } from "./community-feed-links";
import { setCommunityPostTags } from "./community-tags";
import { hasPgCode, isPermissionDenied, UserFacingError } from "./errors";

/**
 * The team's side of Community Phase 2 (docs/COMMUNITY.md "Rich posts"), for the MCP endpoint: rich team posts, a
 * post's media, and searching posts and comments. Everything runs as the person (RLS: the Community module).
 */

type Scope = { agencyId: string; subAccountId: string; userId: string };

export type RichTeamPostInput = {
  channelId: string;
  title: string;
  body: string;
  /** Up to 10 https images; the first is also the post's image_url. */
  images?: string[];
  tagIds?: string[];
  poll?: { options: string[]; multiple?: boolean; closesAt?: Date | null } | null;
  link?: LinkPreview | null;
  /** Owners and admins: someone else on the account's team to post as (docs/COMMUNITY.md "Post as and changing authors"). */
  postAs?: string | null;
};

/** A team post with several images, tags, a link card and a poll with settings. Returns the post's id. */
export async function createRichTeamPost(tx: UserTx, scope: Scope, communityId: string, input: RichTeamPostInput) {
  const images = [...new Set((input.images ?? []).map((u) => u.trim()).filter(Boolean))];
  if (images.length > POST_MAX_IMAGES) throw new UserFacingError(`A post can have up to ${POST_MAX_IMAGES} images.`);
  for (const u of images) if (u.length > 1000 || !/^https:\/\/[^\s"<>]+$/.test(u)) throw new UserFacingError("Images must be https links (upload_media gives you one).");
  if (input.poll && (input.poll.options.length < 2 || input.poll.options.length > 6)) throw new UserFacingError("A poll needs 2 to 6 answers.");
  if (input.poll?.closesAt && input.poll.closesAt.getTime() <= Date.now()) throw new UserFacingError("The poll's closing time is in the past.");
  const id = await createTeamPost(tx, scope, communityId, {
    channelId: input.channelId,
    title: input.title,
    body: input.body,
    imageUrl: images[0] ?? null,
    pollOptions: input.poll ? input.poll.options.join("\n") : null,
    postAs: input.postAs,
  });
  const base = { agencyId: scope.agencyId, subAccountId: scope.subAccountId, postId: id };
  try {
    if (images.length) await tx.insert(communityPostMedia).values(images.map((url, position) => ({ ...base, kind: "image", url, position })));
    if (input.link) {
      const l = input.link;
      await tx.insert(communityPostLinks).values({ ...base, url: l.url, title: l.title?.slice(0, 300) ?? null, description: l.description?.slice(0, 600) ?? null, imageUrl: l.image_url, siteName: l.site_name?.slice(0, 100) ?? null });
    }
    if (input.poll && (input.poll.multiple || input.poll.closesAt)) await tx.insert(communityPollSettings).values({ ...base, multiple: !!input.poll.multiple, closesAt: input.poll.closesAt ?? null });
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("You can't add that to this post.");
    if (hasPgCode(error, "23514")) throw new UserFacingError("One of the images or the link isn't allowed.");
    throw error;
  }
  if (input.tagIds?.length) await setCommunityPostTags(tx, scope, id, input.tagIds);
  return id;
}

export type PostMediaRow = { id: string; kind: string; url: string | null; path: string | null; name: string | null; sizeBytes: number | null; mime: string | null; position: number };

/** A post's images and files, in order. Files show their storage path, never a public link. */
export async function listPostMedia(tx: UserTx, subAccountId: string, postId: string): Promise<PostMediaRow[]> {
  const rows = await tx
    .select({ id: communityPostMedia.id, kind: communityPostMedia.kind, url: communityPostMedia.url, name: communityPostMedia.name, sizeBytes: communityPostMedia.sizeBytes, mime: communityPostMedia.mime, position: communityPostMedia.position })
    .from(communityPostMedia)
    .where(and(eq(communityPostMedia.subAccountId, subAccountId), eq(communityPostMedia.postId, postId)))
    .orderBy(sql`case ${communityPostMedia.kind} when 'image' then 0 when 'file' then 1 else 2 end`, asc(communityPostMedia.position));
  return rows.map((r) => ({ ...r, url: r.kind === "image" ? r.url : null, path: r.kind === "image" ? null : r.url }));
}

export type TeamSearchHit = { type: "post" | "comment"; id: string; postId: string; communityId: string; community: string; title: string | null; body: string; createdAt: Date };

/** Posts and comments matching the words (the team's view, RLS), newest first; optionally in one community or with a tag. */
export async function searchCommunityContent(tx: UserTx, subAccountId: string, q: string, opts: { communityId?: string | null; portalId?: string | null; tag?: string | null; limit?: number } = {}): Promise<TeamSearchHit[]> {
  const words = q.trim().slice(0, 100);
  if (words.length < 2 && !opts.tag) throw new UserFacingError("Search for at least 2 letters, or a tag.");
  const like = `%${words.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const limit = Math.min(Math.max(opts.limit ?? 20, 1), 50);
  const inCommunity = and(
    eq(communityPosts.subAccountId, subAccountId),
    opts.communityId ? eq(communityPosts.communityId, opts.communityId) : undefined,
    opts.portalId ? eq(communities.portalId, opts.portalId) : undefined,
    opts.tag
      ? inArray(
          communityPosts.id,
          tx.select({ id: communityPostTags.postId }).from(communityPostTags).innerJoin(communityTags, eq(communityTags.id, communityPostTags.tagId)).where(and(eq(communityPostTags.subAccountId, subAccountId), eq(communityTags.slug, opts.tag))),
        )
      : undefined,
  );
  const posts = await tx
    .select({ id: communityPosts.id, communityId: communityPosts.communityId, community: communities.name, title: communityPosts.title, body: communityPosts.body, createdAt: communityPosts.createdAt })
    .from(communityPosts)
    .innerJoin(communities, eq(communities.id, communityPosts.communityId))
    .where(and(inCommunity, words.length >= 2 ? or(ilike(communityPosts.title, like), ilike(communityPosts.body, like)) : undefined))
    .orderBy(desc(communityPosts.createdAt))
    .limit(limit);
  const comments =
    words.length >= 2
      ? await tx
          .select({ id: communityComments.id, postId: communityComments.postId, communityId: communityPosts.communityId, community: communities.name, title: communityPosts.title, body: communityComments.body, createdAt: communityComments.createdAt })
          .from(communityComments)
          .innerJoin(communityPosts, eq(communityPosts.id, communityComments.postId))
          .innerJoin(communities, eq(communities.id, communityPosts.communityId))
          .where(and(inCommunity, ilike(communityComments.body, like)))
          .orderBy(desc(communityComments.createdAt))
          .limit(limit)
      : [];
  return [...posts.map((p) => ({ type: "post" as const, postId: p.id, ...p })), ...comments.map((c) => ({ type: "comment" as const, ...c }))]
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .slice(0, limit);
}
