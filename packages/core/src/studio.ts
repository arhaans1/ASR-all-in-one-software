import { reviewComments, reviewLinks, reviewRequests, studioItems, type StudioContent, type UserTx } from "@asr/db";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { UserFacingError } from "./errors";
import { guarded } from "./permissions";
import { descNullsLast } from "./sql-order";

/**
 * Hierarchy phase 6: Project Studio rails. Items (documents for now) are drafted by staff, sent
 * for review (the content is frozen on the review), commented on (text ranges or image regions) and
 * approved or sent back, in the app or by guests through no-login review links. Downstream builders
 * read only approved content (approvedContent). Checks live in the database (app.send_for_review and friends).
 */

const block = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: z.string().max(20_000) }),
  z.object({ type: z.literal("image"), url: z.string().trim().url("Use a full image link").max(2000), alt: z.string().max(300).optional() }),
]);
export const studioContent = z.object({ blocks: z.array(block).max(500) });
export const reviewAnchor = z
  .union([
    z.object({ type: z.literal("text"), block: z.number().int().min(0), start: z.number().int().min(0), end: z.number().int().min(0), quote: z.string().max(1000) }),
    z.object({ type: z.literal("region"), block: z.number().int().min(0), x: z.number().min(0).max(100), y: z.number().min(0).max(100), w: z.number().min(0).max(100), h: z.number().min(0).max(100) }),
  ])
  .nullable()
  .default(null);
export type ReviewAnchor = z.infer<typeof reviewAnchor>;

/** Plain text in, blocks out (a blank line starts a new block; a line that's only an image link becomes an image). */
export function textToContent(text: string): StudioContent {
  const blocks = text
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => (/^https?:\/\/\S+\.(png|jpe?g|webp|gif)(\?\S*)?$/i.test(p) ? { type: "image" as const, url: p } : { type: "text" as const, text: p }));
  return { blocks };
}
export const contentToText = (c: StudioContent) => c.blocks.map((b) => (b.type === "text" ? b.text : b.url)).join("\n\n");

export async function listStudioItems(tx: UserTx, subAccountId: string) {
  return tx
    .select({ id: studioItems.id, title: studioItems.title, status: studioItems.status, itemType: studioItems.itemType, updatedAt: studioItems.updatedAt, approvedReviewId: studioItems.approvedReviewId })
    .from(studioItems)
    .where(eq(studioItems.subAccountId, subAccountId))
    .orderBy(descNullsLast(studioItems.updatedAt));
}

export async function createStudioItem(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, title: string) {
  const t = z.string().trim().min(1, "Give it a title").max(200).parse(title);
  try {
    const [row] = await tx.insert(studioItems).values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, title: t, createdBy: scope.userId }).returning({ id: studioItems.id });
    return row!.id;
  } catch (error) {
    if ((error as { cause?: { code?: string } }).cause?.code === "42501") throw new UserFacingError("You can't create drafts here.");
    throw error;
  }
}

/** Limits for documents brought in from Google Drive (or any long text). */
export const IMPORT_MAX_DOCS = 10;
export const IMPORT_MAX_CHARS = 200_000;
const BLOCK_MAX = 20_000;
const BLOCKS_MAX = 500;

/**
 * Long plain text (an exported Google Doc) into blocks that fit: paragraphs as blocks, a paragraph
 * longer than a block split at line or word breaks, and paragraphs packed together when there would
 * be too many blocks. No image blocks (links in a document stay text).
 */
export function longTextToContent(text: string): StudioContent {
  const paras = text
    .replace(/\r\n?/g, "\n")
    .replace(/\u00a0/g, " ")
    .slice(0, IMPORT_MAX_CHARS)
    .split(/\n\s*\n/)
    .map((p) => p.replace(/[ \t]+$/gm, "").trim())
    .filter(Boolean);
  const pieces: string[] = [];
  for (const p of paras) {
    let rest = p;
    while (rest.length > BLOCK_MAX) {
      const cut = Math.max(rest.lastIndexOf("\n", BLOCK_MAX), rest.lastIndexOf(" ", BLOCK_MAX));
      const at = cut > BLOCK_MAX / 2 ? cut : BLOCK_MAX;
      pieces.push(rest.slice(0, at).trim());
      rest = rest.slice(at).trim();
    }
    if (rest) pieces.push(rest);
  }
  let blocks = pieces;
  if (blocks.length > BLOCKS_MAX) {
    const packed: string[] = [];
    for (const p of pieces) {
      const last = packed[packed.length - 1];
      if (last !== undefined && last.length + p.length + 2 <= BLOCK_MAX) packed[packed.length - 1] = `${last}\n\n${p}`;
      else packed.push(p);
    }
    blocks = packed.slice(0, BLOCKS_MAX);
  }
  return { blocks: blocks.map((t) => ({ type: "text" as const, text: t })) };
}

/** Documents picked in Google Drive become drafts (one each) in Project Studio. Returns their ids. */
export async function importStudioDocuments(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, docs: { title: string; text: string }[]) {
  const list = z
    .array(z.object({ title: z.string().trim().max(500), text: z.string().max(IMPORT_MAX_CHARS * 2) }))
    .min(1, "Pick at least one document")
    .max(IMPORT_MAX_DOCS, `Pick up to ${IMPORT_MAX_DOCS} documents at a time`)
    .parse(docs);
  const ids: string[] = [];
  for (const d of list) {
    const content = longTextToContent(d.text);
    if (!content.blocks.length) throw new UserFacingError(`"${d.title || "A document"}" is empty.`);
    const id = await createStudioItem(tx, scope, (d.title || "Imported document").slice(0, 200));
    await updateStudioItem(tx, id, { title: (d.title || "Imported document").slice(0, 200), content });
    ids.push(id);
  }
  return ids;
}

export async function updateStudioItem(tx: UserTx, itemId: string, input: { title: string; content: z.input<typeof studioContent> }) {
  const rows = await tx
    .update(studioItems)
    .set({ title: z.string().trim().min(1).max(200).parse(input.title), content: studioContent.parse(input.content) })
    .where(eq(studioItems.id, itemId))
    .returning({ id: studioItems.id });
  if (!rows.length) throw new UserFacingError("You can't edit this draft.");
}

/**
 * Deletes a draft (people who can edit Project Studio; RLS). Its review links stop working first, so a client's link
 * can't open a deleted draft's copy: that takes "Send for review" rights, like revoking a link by hand.
 */
export async function deleteStudioItem(tx: UserTx, subAccountId: string, itemId: string) {
  return guarded(async () => {
    const [item] = await tx.select({ id: studioItems.id, itemType: studioItems.itemType }).from(studioItems).where(and(eq(studioItems.subAccountId, subAccountId), eq(studioItems.id, itemId)));
    if (!item) throw new UserFacingError("Draft not found.");
    const reviews = await tx.select({ id: reviewRequests.id }).from(reviewRequests).where(and(eq(reviewRequests.subAccountId, subAccountId), eq(reviewRequests.itemType, item.itemType), eq(reviewRequests.itemId, item.id)));
    if (reviews.length) {
      const [can] = await tx.execute<{ ok: boolean }>(sql`select (app.can(${subAccountId}::uuid, 'project_studio.send_for_review') or app.platform_sub_access(${subAccountId}::uuid)) as ok`);
      if (!can?.ok) throw new UserFacingError("It has been sent for review, so only someone who can send drafts for review can delete it.");
      const links = await tx.select({ id: reviewLinks.id }).from(reviewLinks).where(and(inArray(reviewLinks.reviewRequestId, reviews.map((r) => r.id)), isNull(reviewLinks.revokedAt)));
      for (const l of links) await tx.execute(sql`select app.revoke_review_link(${l.id}::uuid)`);
    }
    const gone = await tx.delete(studioItems).where(and(eq(studioItems.subAccountId, subAccountId), eq(studioItems.id, item.id))).returning({ id: studioItems.id });
    if (!gone.length) throw new UserFacingError("Only people who can edit Project Studio can delete drafts.");
  });
}

export async function getStudioItem(tx: UserTx, subAccountId: string, itemId: string) {
  const [item] = await tx.select().from(studioItems).where(and(eq(studioItems.subAccountId, subAccountId), eq(studioItems.id, itemId)));
  if (!item) return null;
  const reviews = await tx.select().from(reviewRequests).where(and(eq(reviewRequests.itemType, item.itemType), eq(reviewRequests.itemId, item.id))).orderBy(descNullsLast(reviewRequests.createdAt));
  const current = reviews.find((r) => r.status !== "cancelled") ?? null;
  const comments = current
    ? await tx
        .select({
          id: reviewComments.id,
          kind: reviewComments.kind,
          body: reviewComments.body,
          anchor: reviewComments.anchor,
          at: reviewComments.createdAt,
          guestName: reviewComments.guestName,
          author: sql<string | null>`(select coalesce(p.full_name, p.email) from public.profiles p where p.id = ${reviewComments.authorUserId})`,
        })
        .from(reviewComments)
        .where(eq(reviewComments.reviewRequestId, current.id))
        .orderBy(reviewComments.createdAt)
    : [];
  // Every version's links, so a link to an older version can still be turned off (it keeps working until it expires).
  const links = reviews.length
    ? (
        await tx
          .select({ id: reviewLinks.id, reviewRequestId: reviewLinks.reviewRequestId, expiresAt: reviewLinks.expiresAt, revokedAt: reviewLinks.revokedAt, lastUsedAt: reviewLinks.lastUsedAt, hasPassword: sql<boolean>`${reviewLinks.passwordHash} is not null` })
          .from(reviewLinks)
          .where(inArray(reviewLinks.reviewRequestId, reviews.map((r) => r.id)))
          .orderBy(desc(reviewLinks.createdAt))
      ).map(({ reviewRequestId, ...l }) => ({ ...l, older: reviewRequestId !== current?.id }))
    : [];
  return { item, current, history: reviews.filter((r) => r !== current), comments: comments.map((c) => ({ ...c, author: c.guestName ? `${c.guestName} (guest)` : c.author })), links };
}

export const sendForReview = (tx: UserTx, itemId: string, message?: string) =>
  guarded(async () => (await tx.execute<{ id: string }>(sql`select app.send_for_review(${itemId}::uuid, ${message ?? null}) as id`))[0]!.id);
export const createReviewLink = (tx: UserTx, reviewId: string, opts: { password?: string; days?: number } = {}) =>
  guarded(async () => (await tx.execute<{ token: string }>(sql`select app.create_review_link(${reviewId}::uuid, ${opts.password || null}, ${opts.days ?? 14}::int) as token`))[0]!.token);
export const revokeReviewLink = (tx: UserTx, linkId: string) => guarded(async () => void (await tx.execute(sql`select app.revoke_review_link(${linkId}::uuid)`)));
/** A general comment has no anchor: send SQL NULL (JSON `null` would fail the anchor check). */
const anchorJson = (anchor: ReviewAnchor | undefined) => {
  const a = reviewAnchor.parse(anchor ?? null);
  return a ? JSON.stringify(a) : null;
};
export const reviewComment = (tx: UserTx, reviewId: string, body: string, anchor?: ReviewAnchor) =>
  guarded(async () => (await tx.execute<{ id: string }>(sql`select app.review_comment(${reviewId}::uuid, ${body}, ${anchorJson(anchor)}::jsonb) as id`))[0]!.id);
export const reviewEditCopy = (tx: UserTx, reviewId: string, content: z.input<typeof studioContent>) =>
  guarded(async () => void (await tx.execute(sql`select app.review_edit_copy(${reviewId}::uuid, ${JSON.stringify(studioContent.parse(content))}::jsonb)`)));
export const reviewDecide = (tx: UserTx, reviewId: string, decision: "approved" | "changes_requested", note?: string) =>
  guarded(async () => void (await tx.execute(sql`select app.review_decide(${reviewId}::uuid, ${z.enum(["approved", "changes_requested"]).parse(decision)}, ${note ?? null})`)));

/** For downstream builders (pages, workflows): the approved content of an item, or null. Never a draft. */
export async function approvedContent(tx: UserTx, itemType: string, itemId: string): Promise<StudioContent | null> {
  const [r] = await tx.execute<{ c: StudioContent | null }>(sql`select app.approved_content(${itemType}, ${itemId}::uuid) as c`);
  return r?.c ?? null;
}

// ── Guests (no login; run with withAnon) ─────────────────────────────────────────────────
export type GuestReview = {
  title: string;
  content: StudioContent;
  status: "in_review" | "changes_requested" | "approved" | "cancelled";
  message: string | null;
  expires_at: string;
  account: string;
  comments: { id: string; kind: string; body: string; anchor: ReviewAnchor; at: string; author: string | null }[];
};
export type GuestError = "not_found" | "revoked" | "expired" | "password_required" | "wrong_password";

const pgCause = (error: unknown) => ((error as { cause?: { code?: string; message?: string } }).cause ?? error) as { code?: string; message?: string };

function guestError(error: unknown): GuestError | null {
  const cause = pgCause(error);
  if (cause?.code === "P0002") return "not_found";
  if (cause?.code === "28P01") return cause.message === "wrong password" ? "wrong_password" : "password_required";
  if (cause?.code === "42501") return /expired/.test(cause.message ?? "") ? "expired" : "revoked";
  return null;
}
/** Runs in a savepoint, so a refused link leaves the visitor's transaction usable. */
async function asGuest<T>(tx: UserTx, run: (sp: UserTx) => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: GuestError }> {
  try {
    return { ok: true, value: await tx.transaction((sp) => run(sp as unknown as UserTx)) };
  } catch (error) {
    const e = guestError(error);
    if (e) return { ok: false, error: e };
    const cause = pgCause(error);
    if (cause?.code === "22023" && cause.message) throw new UserFacingError(cause.message.charAt(0).toUpperCase() + cause.message.slice(1) + ".");
    throw error;
  }
}
export const guestOpenReview = (tx: UserTx, token: string, password: string | null) =>
  asGuest(tx, async (tx) => (await tx.execute<{ r: GuestReview }>(sql`select app.review_guest_open(${token}, ${password}) as r`))[0]!.r);
export const guestComment = (tx: UserTx, token: string, password: string | null, input: { name: string; body: string; anchor?: ReviewAnchor }) =>
  asGuest(tx, async (tx) => void (await tx.execute(sql`select app.review_guest_comment(${token}, ${password}, ${input.name}, ${input.body}, ${anchorJson(input.anchor)}::jsonb)`)));
export const guestDecide = (tx: UserTx, token: string, password: string | null, input: { name: string; decision: "approved" | "changes_requested"; note?: string }) =>
  asGuest(tx, async (tx) => void (await tx.execute(sql`select app.review_guest_decide(${token}, ${password}, ${input.name}, ${z.enum(["approved", "changes_requested"]).parse(input.decision)}, ${input.note ?? null})`)));

// ── Version history (written by a trigger before each change) ─────────────────────────────
export async function listStudioVersions(tx: UserTx, itemId: string) {
  return tx.execute<{ version: number; title: string; created_at: string; author: string | null }>(sql`
    select v.version, v.title, v.created_at, (select coalesce(p.full_name, p.email) from public.profiles p where p.id = v.created_by) as author
    from public.studio_item_versions v where v.item_id = ${itemId}::uuid order by v.version desc limit 50`);
}
/** Restores an earlier version (the current one is kept as a version too). Needs project_studio.edit. */
export const restoreStudioVersion = (tx: UserTx, itemId: string, version: number) =>
  guarded(async () => void (await tx.execute(sql`select app.restore_studio_version(${itemId}::uuid, ${version}::int)`)));
