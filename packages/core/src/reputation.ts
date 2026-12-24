import { contacts, reputationRequests, reputationSettings, subAccounts, type UserTx } from "@asr/db";
import { and, desc, eq, gte, inArray, isNotNull, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { clientPublicOrigin } from "./client-origin";
import { openConversation, queueMessage, type QueuedMessage } from "./conversations";
import { isPermissionDenied, UserFacingError } from "./errors";
import { reportWindow, type ReportRange } from "./report-window";

// Reputation (docs/REPUTATION.md): ask contacts for a review. Each request carries a private link (/rate/<token>) where
// the contact rates 1-5 and may leave private feedback; everyone is offered the review site, whatever they rate.

type Scope = { agencyId: string; subAccountId: string; userId: string };

export const REVIEW_CHANNELS = ["email", "whatsapp", "whatsapp_qr"] as const;
export type ReviewChannel = (typeof REVIEW_CHANNELS)[number];
export const DEFAULT_REVIEW_MESSAGE = "Hi {{first_name}}, thank you for choosing {{business}}! Could you spare 30 seconds to tell us how we did? {{link}}";
export const DEFAULT_REVIEW_SUBJECT = "How did we do?";
/** One request per contact in this many days. */
export const REVIEW_REQUEST_GAP_DAYS = 7;

const httpsUrl = z
  .string()
  .trim()
  .max(1000, "Keep the link under 1,000 characters")
  .refine((v) => v === "" || /^https:\/\/[^\s"<>]+$/.test(v), "Paste the full review link, starting with https://");

const settingsInput = z.object({
  reviewUrl: httpsUrl,
  message: z
    .string()
    .trim()
    .max(1000, "Keep the message under 1,000 characters")
    .refine((v) => v === "" || v.includes("{{link}}"), "Keep {{link}} in the message: it's where the rating link goes"),
  emailSubject: z.string().trim().max(200, "Keep the subject under 200 characters"),
});

export async function getReviewSettings(tx: UserTx, subAccountId: string) {
  const [row] = await tx.select().from(reputationSettings).where(eq(reputationSettings.subAccountId, subAccountId));
  return {
    reviewUrl: row?.reviewUrl ?? "",
    message: row?.message || DEFAULT_REVIEW_MESSAGE,
    emailSubject: row?.emailSubject || DEFAULT_REVIEW_SUBJECT,
    saved: Boolean(row),
  };
}

export async function saveReviewSettings(tx: UserTx, scope: Omit<Scope, "userId">, input: z.input<typeof settingsInput>) {
  const d = settingsInput.parse(input);
  const values = { reviewUrl: d.reviewUrl || null, message: d.message || null, emailSubject: d.emailSubject || null };
  try {
    await tx
      .insert(reputationSettings)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, ...values })
      .onConflictDoUpdate({ target: reputationSettings.subAccountId, set: values });
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("You need \"Change review settings\" to do that.");
    throw error;
  }
}

/** Fills {{first_name}}, {{business}} and {{link}}. A missing first name reads "there". */
export function reviewMessage(template: string, v: { firstName?: string | null; business: string; link: string }) {
  return template
    .replaceAll("{{first_name}}", v.firstName?.trim() || "there")
    .replaceAll("{{business}}", v.business)
    .replaceAll("{{link}}", v.link);
}

export const reviewLinkPath = (token: string) => `/rate/${token}`;
/** A new private link token (24 URL-safe characters). */
export const newReviewToken = () => randomBytes(18).toString("base64url");

/**
 * Sends a review request to a contact through the chosen channel (it lands in their conversation like any message).
 * Returns the queued message for the caller to deliver after the transaction. Needs "Send review requests" and a review
 * link in the settings; one request per contact a week.
 */
export async function sendReviewRequest(tx: UserTx, scope: Scope, input: { contactId: string; channel: ReviewChannel; origin: string }): Promise<{ requestId: string; queued: QueuedMessage | null }> {
  const channel = z.enum(REVIEW_CHANNELS).parse(input.channel);
  const settings = await getReviewSettings(tx, scope.subAccountId);
  if (!settings.reviewUrl) throw new UserFacingError("Add your review link under Reputation → Settings first.");
  const [contact] = await tx.select({ id: contacts.id, firstName: contacts.firstName }).from(contacts).where(and(eq(contacts.subAccountId, scope.subAccountId), eq(contacts.id, input.contactId)));
  if (!contact) throw new UserFacingError("Contact not found.");
  const since = new Date(Date.now() - REVIEW_REQUEST_GAP_DAYS * 86_400_000);
  const [recent] = await tx.select({ id: reputationRequests.id }).from(reputationRequests).where(and(eq(reputationRequests.contactId, contact.id), gte(reputationRequests.createdAt, since))).limit(1);
  if (recent) throw new UserFacingError(`This contact was asked for a review in the last ${REVIEW_REQUEST_GAP_DAYS} days.`);
  const [account] = await tx.select({ name: subAccounts.name }).from(subAccounts).where(eq(subAccounts.id, scope.subAccountId));
  const token = newReviewToken();
  let requestId: string;
  try {
    const [row] = await tx
      .insert(reputationRequests)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, contactId: contact.id, channel, token, sentBy: scope.userId })
      .returning({ id: reputationRequests.id });
    requestId = row!.id;
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("You need \"Send review requests\" to do that.");
    throw error;
  }
  const link = `${await clientPublicOrigin(tx, scope.subAccountId, input.origin)}${reviewLinkPath(token)}`;
  const body = reviewMessage(settings.message, { firstName: contact.firstName, business: account?.name ?? "us", link });
  try {
    const conversationId = await openConversation(tx, scope, contact.id);
    const queued = await queueMessage(tx, scope, conversationId, { channel, subject: channel === "email" ? settings.emailSubject : undefined, body });
    return { requestId, queued };
  } catch (error) {
    // The message is saved in the contact's conversation, which needs the Conversations module.
    if (isPermissionDenied(error)) throw new UserFacingError("Sending a review request also needs access to Conversations.");
    throw error;
  }
}

/** Bulk review requests take up to 200 contacts at a time (each message is sent straight away). */
export const REVIEW_BULK_LIMIT = 200;

export type BulkReviewResult = {
  queued: QueuedMessage[];
  /** Asked in the last REVIEW_REQUEST_GAP_DAYS days. */
  recent: number;
  /** No email / phone, or unsubscribed from email. */
  unreachable: number;
  /** WhatsApp API only: outside the 24-hour window. */
  outsideWindow: number;
};

/**
 * "Ask for a review" on many contacts (the contacts list's bulk action). Each contact is tried on its own (a
 * savepoint), so one who can't be asked is skipped and the rest go ahead. Problems that apply to everyone (no review
 * link, channel not connected, no permission, plan limit) stop the whole batch before anything is sent. Returns the
 * queued messages for the caller to deliver after the transaction.
 */
export async function bulkReviewRequests(tx: UserTx, scope: Scope, input: { ids: string[]; channel: ReviewChannel; origin: string }): Promise<BulkReviewResult> {
  const ids = z.array(z.uuid()).min(1, "Select at least one contact").max(REVIEW_BULK_LIMIT, `Ask up to ${REVIEW_BULK_LIMIT} contacts at a time`).parse(input.ids);
  const channel = z.enum(REVIEW_CHANNELS).parse(input.channel);
  const settings = await getReviewSettings(tx, scope.subAccountId);
  if (!settings.reviewUrl) throw new UserFacingError("Add your review link under Reputation → Settings first.");
  const out: BulkReviewResult = { queued: [], recent: 0, unreachable: 0, outsideWindow: 0 };
  const unsubscribed = channel === "email"
    ? new Set((await tx.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.subAccountId, scope.subAccountId), inArray(contacts.id, ids), isNotNull(contacts.unsubscribedAt)))).map((r) => r.id))
    : new Set<string>();
  for (const contactId of ids) {
    if (unsubscribed.has(contactId)) { out.unreachable++; continue; }
    try {
      const { queued } = await tx.transaction((sp) => sendReviewRequest(sp, scope, { contactId, channel, origin: input.origin }));
      if (queued) out.queued.push(queued);
    } catch (error) {
      const msg = error instanceof UserFacingError ? error.message : "";
      if (msg.includes("asked for a review in the last")) out.recent++;
      else if (msg.includes("has no email") || msg.includes("has no phone") || msg === "Contact not found.") out.unreachable++;
      else if (msg.includes("within 24 hours")) out.outsideWindow++;
      else throw error;
    }
  }
  return out;
}

export type ReviewRequestRow = Awaited<ReturnType<typeof listReviewRequests>>[number];

/** The latest requests (newest first), with the contact's name. */
export async function listReviewRequests(tx: UserTx, subAccountId: string, opts: { contactId?: string; limit?: number } = {}) {
  return tx
    .select({
      id: reputationRequests.id,
      contactId: reputationRequests.contactId,
      contactName: sql<string>`coalesce(nullif(trim(concat_ws(' ', ${contacts.firstName}, ${contacts.lastName})), ''), ${contacts.email}, ${contacts.phone}, 'Contact')`,
      channel: reputationRequests.channel,
      createdAt: reputationRequests.createdAt,
      openedAt: reputationRequests.openedAt,
      rating: reputationRequests.rating,
      feedback: reputationRequests.feedback,
      ratedAt: reputationRequests.ratedAt,
      reviewClickedAt: reputationRequests.reviewClickedAt,
      testimonial: reputationRequests.testimonial,
      publicOk: reputationRequests.publicOk,
      shownAt: reputationRequests.shownAt,
    })
    .from(reputationRequests)
    .innerJoin(contacts, eq(contacts.id, reputationRequests.contactId))
    .where(and(eq(reputationRequests.subAccountId, subAccountId), opts.contactId ? eq(reputationRequests.contactId, opts.contactId) : undefined))
    .orderBy(desc(reputationRequests.createdAt))
    .limit(Math.min(opts.limit ?? 100, 500));
}

/** Counts for the last `days` days: sent, opened, rated, the average and spread of ratings, and clicks to the review site. */
export async function reviewStats(tx: UserTx, subAccountId: string, range: ReportRange = 30) {
  const { since, until } = reportWindow(subAccountId, range);
  const [row] = await tx
    .select({
      sent: sql<number>`count(*)::int`,
      opened: sql<number>`count(${reputationRequests.openedAt})::int`,
      rated: sql<number>`count(${reputationRequests.rating})::int`,
      average: sql<number | null>`round(avg(${reputationRequests.rating}), 1)::float`,
      clicked: sql<number>`count(${reputationRequests.reviewClickedAt})::int`,
      feedback: sql<number>`count(${reputationRequests.feedback})::int`,
      stars: sql<number[]>`array[${sql.join([1, 2, 3, 4, 5].map((n) => sql`count(*) filter (where ${reputationRequests.rating} = ${n})::int`), sql`, `)}]`,
    })
    .from(reputationRequests)
    .where(and(eq(reputationRequests.subAccountId, subAccountId), sql`${reputationRequests.createdAt} >= ${since}`, sql`${reputationRequests.createdAt} < ${until}`));
  return { sent: row?.sent ?? 0, opened: row?.opened ?? 0, rated: row?.rated ?? 0, average: row?.average ?? null, clicked: row?.clicked ?? 0, feedback: row?.feedback ?? 0, stars: row?.stars ?? [0, 0, 0, 0, 0] };
}

// ── The contact's link (signed out: withAnon) ────────────────────────────────────────────────────────────────────

export type PublicReviewRequest = {
  business: string | null;
  first_name: string | null;
  rating: number | null;
  has_feedback: boolean;
  has_review_url: boolean;
  has_testimonial: boolean;
  public_ok: boolean;
};

const cleanToken = (token: string) => (/^[A-Za-z0-9_-]{20,64}$/.test(token) ? token : null);

/** Opens a request (marks it opened the first time). Null for an unknown link. */
export async function openReviewRequest(tx: UserTx, token: string): Promise<PublicReviewRequest | null> {
  const t = cleanToken(token);
  if (!t) return null;
  const [row] = await tx.execute<{ r: PublicReviewRequest | null }>(sql`select app.reputation_open(${t}) as r`);
  return row?.r ?? null;
}

/** Saves the contact's rating (the first one counts) and optional private feedback. */
export async function rateReviewRequest(tx: UserTx, token: string, rating: number, feedback = ""): Promise<{ rating: number; has_feedback: boolean } | null> {
  const t = cleanToken(token);
  if (!t) return null;
  const stars = z.coerce.number().int().min(1, "Pick 1 to 5 stars").max(5, "Pick 1 to 5 stars").parse(rating);
  const [row] = await tx.execute<{ r: { rating: number; has_feedback: boolean } | null }>(sql`select app.reputation_rate(${t}, ${stars}::int, ${feedback.slice(0, 2000)}) as r`);
  return row?.r ?? null;
}

/** The review site for this request (recording the click), or null. Only https links are ever stored. */
export async function reviewSiteLink(tx: UserTx, token: string): Promise<string | null> {
  const t = cleanToken(token);
  if (!t) return null;
  const [row] = await tx.execute<{ url: string | null }>(sql`select app.reputation_review_link(${t}) as url`);
  const url = row?.url ?? null;
  return url && /^https:\/\//.test(url) ? url : null;
}

/** The contact's words for others to read (once, after rating) and whether they may be shown on the website. */
export async function saveReviewTestimonial(tx: UserTx, token: string, text: string, publicOk: boolean): Promise<{ has_testimonial: boolean; public_ok: boolean } | null> {
  const t = cleanToken(token);
  if (!t) return null;
  const words = text.trim().slice(0, 1000);
  if (!words) throw new UserFacingError("Write a few words first.");
  const [row] = await tx.execute<{ r: { has_testimonial: boolean; public_ok: boolean } | null }>(sql`select app.reputation_testimonial(${t}, ${words}, ${publicOk}) as r`);
  return row?.r ?? null;
}

// ── Reviews widget (docs/REPUTATION.md "Reviews widget") ─────────────────────────────────────────────────────────

/** Show a review on the website or hide it again (Change review settings). Only reviews the contact allowed. */
export async function setReviewShown(tx: UserTx, subAccountId: string, requestId: string, shown: boolean) {
  const [r] = await tx
    .select({ id: reputationRequests.id, publicOk: reputationRequests.publicOk, rating: reputationRequests.rating })
    .from(reputationRequests)
    .where(and(eq(reputationRequests.id, requestId), eq(reputationRequests.subAccountId, subAccountId)));
  if (!r) throw new UserFacingError("That review doesn't exist.");
  if (shown && (!r.publicOk || r.rating === null)) throw new UserFacingError("Only reviews the customer allowed can be shown.");
  try {
    const rows = await tx
      .update(reputationRequests)
      .set({ shownAt: shown ? sql`coalesce(${reputationRequests.shownAt}, now())` : null })
      .where(eq(reputationRequests.id, requestId))
      .returning({ id: reputationRequests.id });
    if (!rows.length) throw new UserFacingError("You can't change which reviews are shown.");
  } catch (e) {
    if (isPermissionDenied(e)) throw new UserFacingError("You can't change which reviews are shown.");
    throw e;
  }
}

export type PublicReview = { name: string; rating: number; text: string | null; date: string };

/** The reviews an account shows (signed out: withAnon); null for an unknown account or when Reputation is off. */
export async function publicReviews(tx: UserTx, subAccountId: string, limit = 12): Promise<{ business: string; reviews: PublicReview[] } | null> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(subAccountId)) return null;
  const [row] = await tx.execute<{ r: { business: string; reviews: PublicReview[] } | null }>(sql`select app.public_reviews(${subAccountId}::uuid, ${Math.trunc(limit)}::int) as r`);
  return row?.r ?? null;
}

/** The embeddable reviews page and its iframe snippet. */
export const reviewsWidgetPath = (subAccountId: string) => `/reviews/${subAccountId}`;
export function reviewsEmbedCode(origin: string, subAccountId: string) {
  return `<iframe src="${origin}${reviewsWidgetPath(subAccountId)}" title="Reviews" style="width:100%;height:520px;border:0" loading="lazy"></iframe>`;
}
