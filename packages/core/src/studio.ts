import { reviewComments, reviewLinks, reviewRequests, studioItems, type StudioContent, type UserTx } from "@asr/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { UserFacingError } from "./errors";
import { guarded } from "./permissions";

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
    .orderBy(desc(studioItems.updatedAt));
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

export async function updateStudioItem(tx: UserTx, itemId: string, input: { title: string; content: z.input<typeof studioContent> }) {
  const rows = await tx
    .update(studioItems)
    .set({ title: z.string().trim().min(1).max(200).parse(input.title), content: studioContent.parse(input.content) })
    .where(eq(studioItems.id, itemId))
    .returning({ id: studioItems.id });
  if (!rows.length) throw new UserFacingError("You can't edit this draft.");
}

export async function getStudioItem(tx: UserTx, subAccountId: string, itemId: string) {
  const [item] = await tx.select().from(studioItems).where(and(eq(studioItems.subAccountId, subAccountId), eq(studioItems.id, itemId)));
  if (!item) return null;
  const reviews = await tx.select().from(reviewRequests).where(and(eq(reviewRequests.itemType, item.itemType), eq(reviewRequests.itemId, item.id))).orderBy(desc(reviewRequests.createdAt));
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
  const links = current
    ? await tx
        .select({ id: reviewLinks.id, expiresAt: reviewLinks.expiresAt, revokedAt: reviewLinks.revokedAt, lastUsedAt: reviewLinks.lastUsedAt, hasPassword: sql<boolean>`${reviewLinks.passwordHash} is not null` })
        .from(reviewLinks)
        .where(eq(reviewLinks.reviewRequestId, current.id))
        .orderBy(desc(reviewLinks.createdAt))
    : [];
  return { item, current, history: reviews.filter((r) => r !== current), comments: comments.map((c) => ({ ...c, author: c.guestName ? `${c.guestName} (guest)` : c.author })), links };
}

export const sendForReview = (tx: UserTx, itemId: string, message?: string) =>
  guarded(async () => (await tx.execute<{ id: string }>(sql`select app.send_for_review(${itemId}::uuid, ${message ?? null}) as id`))[0]!.id);
export const createReviewLink = (tx: UserTx, reviewId: string, opts: { password?: string; days?: number } = {}) =>
  guarded(async () => (await tx.execute<{ token: string }>(sql`select app.create_review_link(${reviewId}::uuid, ${opts.password || null}, ${opts.days ?? 14}::int) as token`))[0]!.token);
export const revokeReviewLink = (tx: UserTx, linkId: string) => guarded(async () => void (await tx.execute(sql`select app.revoke_review_link(${linkId}::uuid)`)));
export const reviewComment = (tx: UserTx, reviewId: string, body: string, anchor?: ReviewAnchor) =>
  guarded(async () => (await tx.execute<{ id: string }>(sql`select app.review_comment(${reviewId}::uuid, ${body}, ${JSON.stringify(reviewAnchor.parse(anchor ?? null))}::jsonb) as id`))[0]!.id);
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
  asGuest(tx, async (tx) => void (await tx.execute(sql`select app.review_guest_comment(${token}, ${password}, ${input.name}, ${input.body}, ${JSON.stringify(reviewAnchor.parse(input.anchor ?? null))}::jsonb)`)));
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
