import "server-only";
import {
  bulkReviewRequests,
  deliverMessage,
  getReviewSettings,
  listReviewRequests,
  REVIEW_BULK_LIMIT,
  REVIEW_CHANNELS,
  reviewsEmbedCode,
  reviewStats,
  reviewsWidgetPath,
  saveReviewSettings,
  sendReviewRequest,
  setReviewShown,
} from "@asr/core";
import { z } from "zod";
import { requireModuleAccess } from "./access";
import { subArg, type McpCtx, type ToolFn } from "./context";

/**
 * Reputation as tools (docs/REPUTATION.md): review settings, requests with ratings and the customers' words, sending a
 * request, and the reviews widget. Run as the person (row-level security); permissions as in the app
 * (reputation.view / send / manage).
 */
export function reputationTools(tool: ToolFn, ctx: McpCtx) {
  async function account(subAccountId?: string) {
    const a = await ctx.account(subAccountId);
    requireModuleAccess(a, "reputation");
    return a;
  }
  const widget = (sub: string) => ({ widget_url: `${ctx.origin}${reviewsWidgetPath(sub)}`, embed_code: reviewsEmbedCode(ctx.origin, sub) });

  tool(
    "list_review_requests",
    "A client account's review requests, newest first: contact, channel, opened / rated / went to the review site, the 1-5 rating, private feedback, the customer's words for the website (testimonial), whether they allowed showing them (public_ok) and whether they're shown in the reviews widget. Also the last 30 days' numbers, the review settings and the widget link / embed code.",
    { ...subArg, contact_id: z.uuid().optional(), limit: z.number().int().min(1).max(500).optional() },
    async ({ sub_account_id, contact_id, limit }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => ({
        settings: await getReviewSettings(tx, sub),
        last_30_days: await reviewStats(tx, sub, 30),
        requests: (await listReviewRequests(tx, sub, { contactId: contact_id, limit: limit ?? 100 })).map((r) => ({
          id: r.id,
          contact_id: r.contactId,
          contact: r.contactName,
          channel: r.channel,
          sent_at: r.createdAt,
          opened_at: r.openedAt,
          rating: r.rating,
          feedback: r.feedback,
          went_to_review_site_at: r.reviewClickedAt,
          testimonial: r.testimonial,
          public_ok: r.publicOk,
          shown: !!r.shownAt,
        })),
        ...widget(sub),
        url: `${ctx.origin}/s/${sub}/reputation`,
      }));
    },
    { readOnly: true },
  );

  tool(
    "update_review_settings",
    "Set where customers post a review (review_url: an https link such as Google Business Profile's https://g.page/r/…/review), the request message ({{first_name}}, {{business}} and {{link}}; {{link}} is required) and the email subject. Needs \"Change review settings\". Only what's passed changes.",
    { ...subArg, review_url: z.string().max(1000).optional(), message: z.string().max(1000).optional(), email_subject: z.string().max(200).optional() },
    async ({ sub_account_id, review_url, message, email_subject }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const cur = await getReviewSettings(tx, sub);
        await saveReviewSettings(tx, { agencyId: a.scope.agencyId, subAccountId: sub }, { reviewUrl: review_url ?? cur.reviewUrl, message: message ?? cur.message, emailSubject: email_subject ?? cur.emailSubject });
        return { settings: await getReviewSettings(tx, sub) };
      });
    },
  );

  tool(
    "send_review_request",
    "Ask one contact for a review now, through the account's own email or WhatsApp (channel: email, whatsapp_qr or whatsapp, the API, inside its 24-hour window). The message carries the contact's private rating link and lands in their conversation. Once per contact every 7 days. Needs \"Send review requests\" and the review link set.",
    { ...subArg, contact_id: z.uuid(), channel: z.enum(REVIEW_CHANNELS) },
    async ({ sub_account_id, contact_id, channel }) => {
      const a = await account(sub_account_id);
      const { requestId, queued } = await ctx.as((tx) => sendReviewRequest(tx, a.scope, { contactId: contact_id, channel, origin: ctx.origin }));
      const status = queued ? await ctx.service((tx) => deliverMessage(tx, queued)) : "failed";
      return { request_id: requestId, status };
    },
  );

  tool(
    "set_review_shown",
    "Show a review in the account's reviews widget (shown: true) or hide it (false). Only reviews whose customer allowed it (public_ok in list_review_requests) can be shown. Needs \"Change review settings\". Returns the widget link and embed code.",
    { ...subArg, request_id: z.uuid(), shown: z.boolean() },
    async ({ sub_account_id, request_id, shown }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      await ctx.as((tx) => setReviewShown(tx, sub, request_id, shown));
      return { request_id, shown, ...widget(sub) };
    },
  );

  tool(
    "send_review_requests",
    `Ask up to ${REVIEW_BULK_LIMIT} contacts for a review at once (contact ids from search_contacts), like "Ask for a review" on the contacts list: channel email, whatsapp_qr or whatsapp. Contacts asked in the last 7 days, without an email (or unsubscribed) or phone, or outside WhatsApp's 24-hour window are skipped and counted. Needs "Send review requests" and the review link set. Ask the user first.`,
    { ...subArg, contact_ids: z.array(z.uuid()).min(1).max(REVIEW_BULK_LIMIT), channel: z.enum(REVIEW_CHANNELS) },
    async ({ sub_account_id, contact_ids, channel }) => {
      const a = await account(sub_account_id);
      const r = await ctx.as((tx) => bulkReviewRequests(tx, a.scope, { ids: contact_ids, channel, origin: ctx.origin }));
      let failed = 0;
      for (let i = 0; i < r.queued.length; i += 5) {
        const results = await Promise.all(r.queued.slice(i, i + 5).map((q) => ctx.service((tx) => deliverMessage(tx, q)).catch(() => "failed" as const)));
        failed += results.filter((x) => x === "failed").length;
      }
      return { sent: r.queued.length - failed, failed, skipped: { askedInLastWeek: r.recent, unreachable: r.unreachable, outsideWhatsAppWindow: r.outsideWindow } };
    },
  );
}
