import { communityFeedSettings, communityPostTags, communityPosts, communityTags, type UserTx } from "@asr/db";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { POST_MAX_TAGS, type TagColor } from "./community-feed";
import { hasPgCode, isPermissionDenied, isUniqueViolation, UserFacingError } from "./errors";

/**
 * Post tags and the feed's settings (docs/COMMUNITY.md "Tags", "Member polls", "Blocked words"), set by the team per
 * portal with its own session (RLS: anyone with the community module reads, admins and moderators change them).
 */

export const TAG_COLORS = ["primary", "secondary", "success", "warning", "danger", "link", "muted"] as const satisfies readonly TagColor[];
export const MAX_TAGS_PER_PORTAL = 50;
export type TagScope = { agencyId: string; subAccountId: string; portalId?: string };
const portalOf = (s: { subAccountId: string; portalId?: string }) => s.portalId ?? s.subAccountId;

const denied = (error: unknown): never => {
  if (isPermissionDenied(error)) throw new UserFacingError("Only admins and moderators can change tags and community settings.");
  if (isUniqueViolation(error)) throw new UserFacingError("A tag with that name already exists.");
  throw error;
};

/** A tag's slug from its name: lowercase letters, digits and dashes. */
export function tagSlug(name: string): string {
  return (
    name
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40)
      .replace(/-+$/g, "") || "tag"
  );
}

export const tagInput = z.object({
  name: z.string().trim().min(1, "Name the tag").max(40, "Keep tag names to 40 characters"),
  color: z.enum(TAG_COLORS).default("primary"),
});

export type CommunityTagRow = { id: string; name: string; slug: string; color: TagColor; position: number; posts: number };

export async function listCommunityTags(tx: UserTx, subAccountId: string, portalId: string = subAccountId): Promise<CommunityTagRow[]> {
  const rows = await tx
    .select({
      id: communityTags.id,
      name: communityTags.name,
      slug: communityTags.slug,
      color: communityTags.color,
      position: communityTags.position,
      posts: sql<number>`(select count(*)::int from community_post_tags pt where pt.tag_id = ${communityTags.id})`,
    })
    .from(communityTags)
    .where(and(eq(communityTags.subAccountId, subAccountId), eq(communityTags.portalId, portalId)))
    .orderBy(asc(communityTags.position), asc(communityTags.name));
  return rows as CommunityTagRow[];
}

/** Adds a tag, or returns the existing one with the same name (idempotent by name). */
export async function createCommunityTag(tx: UserTx, scope: TagScope, input: z.input<typeof tagInput>) {
  const v = tagInput.parse(input);
  const portalId = portalOf(scope);
  const slug = tagSlug(v.name);
  const [existing] = await tx.select().from(communityTags).where(and(eq(communityTags.portalId, portalId), eq(communityTags.slug, slug)));
  if (existing) return { tag: existing, created: false };
  const [{ n } = { n: 0 }] = await tx.select({ n: sql<number>`count(*)::int` }).from(communityTags).where(eq(communityTags.portalId, portalId));
  if (n >= MAX_TAGS_PER_PORTAL) throw new UserFacingError(`A portal can have up to ${MAX_TAGS_PER_PORTAL} tags.`);
  try {
    const [tag] = await tx
      .insert(communityTags)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, portalId, name: v.name, slug, color: v.color, position: n })
      .returning();
    return { tag: tag!, created: true };
  } catch (error) {
    return denied(error);
  }
}

export async function updateCommunityTag(tx: UserTx, subAccountId: string, tagId: string, input: { name?: string; color?: TagColor }) {
  const set: Partial<typeof communityTags.$inferInsert> = {};
  if (input.name !== undefined) {
    const name = tagInput.shape.name.parse(input.name);
    set.name = name;
    set.slug = tagSlug(name);
  }
  if (input.color !== undefined) set.color = z.enum(TAG_COLORS).parse(input.color);
  if (!Object.keys(set).length) throw new UserFacingError("Nothing to change.");
  try {
    const [tag] = await tx.update(communityTags).set(set).where(and(eq(communityTags.subAccountId, subAccountId), eq(communityTags.id, tagId))).returning();
    if (!tag) throw new UserFacingError("That tag is gone, or you can't change it.");
    return tag;
  } catch (error) {
    if (error instanceof UserFacingError) throw error;
    return denied(error);
  }
}

/** Deletes a tag; posts keep their text, the tag just comes off them. */
export async function deleteCommunityTag(tx: UserTx, subAccountId: string, tagId: string) {
  try {
    const rows = await tx.delete(communityTags).where(and(eq(communityTags.subAccountId, subAccountId), eq(communityTags.id, tagId))).returning({ id: communityTags.id });
    if (!rows.length) throw new UserFacingError("That tag is gone, or you can't delete it.");
  } catch (error) {
    if (error instanceof UserFacingError) throw error;
    denied(error);
  }
}

/** Puts the portal's tags in this order (ids not listed keep their place after them). */
export async function reorderCommunityTags(tx: UserTx, subAccountId: string, portalId: string, ids: string[]) {
  const tags = await listCommunityTags(tx, subAccountId, portalId);
  const known = new Set(tags.map((t) => t.id));
  const order = [...ids.filter((id) => known.has(id)), ...tags.map((t) => t.id).filter((id) => !ids.includes(id))];
  try {
    for (const [i, id] of order.entries()) await tx.update(communityTags).set({ position: i }).where(and(eq(communityTags.subAccountId, subAccountId), eq(communityTags.id, id)));
  } catch (error) {
    denied(error);
  }
  return order;
}

/** Sets a post's tags (up to 3, the post's own portal). The post's author on the team, or admins and moderators. */
export async function setCommunityPostTags(tx: UserTx, scope: { agencyId: string; subAccountId: string }, postId: string, tagIds: string[]) {
  const ids = [...new Set(tagIds)];
  if (ids.length > POST_MAX_TAGS) throw new UserFacingError("A post can have up to 3 tags.");
  const [post] = await tx.select({ id: communityPosts.id }).from(communityPosts).where(and(eq(communityPosts.subAccountId, scope.subAccountId), eq(communityPosts.id, postId)));
  if (!post) throw new UserFacingError("That post is gone.");
  try {
    await tx.delete(communityPostTags).where(and(eq(communityPostTags.subAccountId, scope.subAccountId), eq(communityPostTags.postId, postId)));
    if (ids.length) {
      await tx.insert(communityPostTags).values(ids.map((tagId) => ({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, postId, tagId })));
    }
  } catch (error) {
    if (hasPgCode(error, "22023")) throw new UserFacingError("Use tags of the post's own portal (up to 3).");
    if (hasPgCode(error, "23503")) throw new UserFacingError("One of those tags is gone.");
    if (isPermissionDenied(error)) throw new UserFacingError("Only the post's author, admins and moderators can change its tags.");
    throw error;
  }
  return tx
    .select({ id: communityTags.id, name: communityTags.name, slug: communityTags.slug })
    .from(communityTags)
    .where(and(eq(communityTags.subAccountId, scope.subAccountId), ids.length ? inArray(communityTags.id, ids) : sql`false`));
}

// ── Feed settings (per portal) ─────────────────────────────────────────────────────────────────────────────────────

export type FeedSettings = { memberPolls: boolean; blockedWords: string[] };
export async function getFeedSettings(tx: UserTx, subAccountId: string, portalId: string = subAccountId): Promise<FeedSettings> {
  const [row] = await tx
    .select({ memberPolls: communityFeedSettings.memberPolls, blockedWords: communityFeedSettings.blockedWords })
    .from(communityFeedSettings)
    .where(and(eq(communityFeedSettings.subAccountId, subAccountId), eq(communityFeedSettings.portalId, portalId)));
  return row ?? { memberPolls: true, blockedWords: [] };
}

/** Blocked words typed one per line or comma-separated: trimmed, lowercased, no duplicates, up to 200. */
export function parseBlockedWords(value: string | string[]): string[] {
  const list = (Array.isArray(value) ? value : value.split(/[\n,]/)).map((w) => w.trim().toLowerCase().slice(0, 60)).filter(Boolean);
  const out = [...new Set(list)];
  if (out.length > 200) throw new UserFacingError("Keep the list to 200 words.");
  return out;
}

export async function setFeedSettings(tx: UserTx, scope: TagScope, input: Partial<FeedSettings>) {
  const portalId = portalOf(scope);
  const current = await getFeedSettings(tx, scope.subAccountId, portalId);
  const next = { memberPolls: input.memberPolls ?? current.memberPolls, blockedWords: input.blockedWords ? parseBlockedWords(input.blockedWords) : current.blockedWords };
  try {
    await tx
      .insert(communityFeedSettings)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, portalId, ...next })
      .onConflictDoUpdate({ target: communityFeedSettings.portalId, set: next });
  } catch (error) {
    denied(error);
  }
  return next;
}
