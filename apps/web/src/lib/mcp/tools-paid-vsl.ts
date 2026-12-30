import "server-only";
import {
  clientPageUrl,
  AutomationChangesNeedConfirm,
  bookingQuestionsSchema,
  canManage,
  followupInput,
  instantiateFunnelTemplate,
  paidVslLeads,
  paidVslOverview,
  paidVslPayments,
  paidVslWatchProgress,
  setPaidVslFollowup,
  updatePaidVsl,
  UserFacingError,
} from "@asr/core";
import { z } from "zod";
import { requireModuleAccess } from "./access";
import { subArg, type McpCtx, type ToolFn } from "./context";

/**
 * Paid VSL call booking funnels (docs/FUNNELS.md "Paid VSL call booking"): create, read, change and report on one
 * through the MCP server, like in the app. Pages, forms, calendars, pipelines and automations can also be edited with
 * their own tools; these cover the whole funnel in a few calls.
 */
export function paidVslTools(tool: ToolFn, ctx: McpCtx) {
  const funnelUrl = (sub: string, id: string) => `${ctx.origin}/s/${sub}/funnels/${id}`;
  const ADMIN = "Only admins can change funnels.";
  const admin = async (sub?: string) => {
    const a = await ctx.account(sub);
    if (!canManage(a.level)) throw new UserFacingError(ADMIN);
    return a;
  };
  const reader = async (sub?: string) => {
    const a = await ctx.account(sub);
    requireModuleAccess(a, "funnels");
    return a;
  };
  const overview = async (sub: string, id: string) => {
    const o = await ctx.as((tx) => paidVslOverview(tx, sub, id));
    const origins = await ctx.audience(sub);
    const live = (slug: string | null | undefined) => (slug ? clientPageUrl(origins, sub, slug) : null);
    return {
      ...o,
      landing: o.landing ? { ...o.landing, liveUrl: live(o.landing.slug) } : null,
      watch: o.watch ? { ...o.watch, liveUrl: live(o.watch.slug), access: "Only buyers (straight after paying) or people opening their own emailed watch link ({{funnel.watch_link}}) can play it." } : null,
      booking: { ...o.booking, liveUrl: live(o.booking.slug) },
      url: funnelUrl(sub, id),
    };
  };

  const videoUrl = z.string().max(1000).describe("A Library video (upload_media or pick_library_media, MP4, MOV or WebM; pass its URL), or a YouTube (unlisted is fine) or Vimeo link. Google Drive links are refused (Google limits how often a file plays). It plays with no seeking, scrub bar or speed change; play/pause only, and it pauses when the tab is hidden.");
  const minutes = z.number().min(0).max(600).describe('Minutes of actual watching before "Book your call" appears (0 = straight away; decimals for seconds: 0.5 = 30 s). Counted on the server, remembered on reload.');
  const channel = z.enum(["qr", "api", "none"]).describe("WhatsApp for the funnel's messages: qr (linked number, free text), api (official, approved templates only) or none");

  tool(
    "create_paid_vsl_funnel",
    'Create a "Paid VSL call booking" funnel (admins), all as drafts: a landing page whose buttons open a pop-up form (name, phone, email), a checkout for a small payment (its own product, ₹99 by default, on sale once published; it uses the connected gateway: Razorpay first, else PayU, Cashfree, Instamojo or Stripe; PayPal cannot take ₹), a locked watch page (buyers only), a booking page (once booked, people go on to the confirmation page), a confirmation page, a pipeline (Registered, Paid, Watched, Booked), the abandoned-payment follow-up and the paid / watched / booked / no-show automations. Every page starts in the account\'s brand (brand kit colour and font), and the pop-up form and booking calendar follow it, so all steps match; set_funnel_look changes the whole funnel at once. Nothing sends until publish_funnel. Needs a payment gateway connected (connect_payment_gateway) to take payments; switch it later with update_paid_vsl_funnel gateway.',
    {
      ...subArg,
      name: z.string().trim().min(1).max(80).describe("Funnel name, e.g. Strategy call VSL"),
      price: z.string().trim().min(1).max(40).default("₹99").describe('What it costs to watch, e.g. "₹99" or "199"'),
      video_url: videoUrl.optional(),
      book_after_minutes: minutes.default(10),
      calendar_id: z.uuid().optional().describe("The booking calendar (list_calendars)"),
      whatsapp_channel: channel.default("qr"),
      timezone: z.string().max(60).default("Asia/Kolkata"),
    },
    async ({ sub_account_id, name, price, video_url, book_after_minutes, calendar_id, whatsapp_channel, timezone }) => {
      const a = await admin(sub_account_id);
      const sub = a.scope.subAccountId;
      const created = await ctx.as((tx) =>
        instantiateFunnelTemplate(tx, a.scope, { type: "paid_vsl_call", name, settings: { price, bookAfterMinutes: book_after_minutes, timezone, whatsappChannel: whatsapp_channel, ...(video_url ? { videoUrl: video_url } : {}), ...(calendar_id ? { calendarId: calendar_id } : {}) } }),
      );
      return { ...(await overview(sub, created.id)), next: "Fill in the video link, calendar and qualifying questions (update_paid_vsl_funnel), replace the [placeholder] copy (update_paid_vsl_funnel / update_section / set_paid_vsl_followup / update_workflow), connect the payment gateway (and set update_paid_vsl_funnel gateway if it isn't the one shown in payment.gateway), then publish_funnel." };
    },
  );

  tool(
    "get_paid_vsl_funnel",
    "Everything a Paid VSL call booking funnel is made of, in one read: settings (price, video link, minutes before the Book button, calendar, WhatsApp), the product and its payment gateway (payment.gateway: which one, connected, test/live, key's last 4 only), the landing page's hero and pop-up, the pop-up form's fields and button, the watch page's player settings (watch.player, with unlockNote: the line under the video until the button appears, null = the default line, an empty string = hidden; unlockNoteShown: the line as shown, {time} = time left; unlockButtonHtml: your own button HTML once it unlocks, null = the default button; unlockButtonShown: custom or default), the booking calendar and its qualifying questions, pipeline stages, the abandoned-payment reminders, its automations and checklist, with live links.",
    { ...subArg, funnel_id: z.uuid() },
    async ({ sub_account_id, funnel_id }) => {
      const a = await reader(sub_account_id);
      return overview(a.scope.subAccountId, funnel_id);
    },
    { readOnly: true },
  );

  tool(
    "update_paid_vsl_funnel",
    'Change a Paid VSL call booking funnel (admins); only what\'s passed changes. Settings: price (the funnel\'s product follows), gateway (the checkout\'s payment gateway: razorpay, payu, cashfree, instamojo, stripe or paypal; must be connected; PayPal cannot take INR), video_url, book_after_minutes, calendar_id (its booking pages and automations follow; null clears), whatsapp_channel. Content: landing (the hero\'s heading, subheading, button text), popup (the pop-up\'s heading and subheading, the form\'s button text and thank-you message), player (the watch page\'s heading, subheading, its own video link or null for the funnel\'s, its own unlock minutes or null for the funnel\'s, button text, tag added on unlock, message for people without access, unlock_note: the line under the video until the button appears, {time} = time left, null = default, "" = hidden; unlock_button_html: your own button HTML/CSS once the video unlocks, {href} = the buyer\'s booking link, null = the default button). Any part of the watch page can also be hidden until the video unlocks: update_node / update_section with hide_until_video_unlocks. Also qualifying_questions (the booking calendar\'s questions, replaced) and stage_names (rename Registered / Paid / Watched / Booked). Page changes go live at once when the funnel is published. Changing the calendar or WhatsApp channel only re-points the funnel\'s automations (their triggers and "before the call" waits, or the channel on their WhatsApp steps); their copy, waits, deal names and extra steps stay. When steps would need an OK first (QR → API WhatsApp, WhatsApp turned off), nothing is saved and needsConfirmation lists them: show the user and call again with confirm_automation_changes: true only once they agree. Returns the funnel as get_paid_vsl_funnel does.',
    {
      ...subArg,
      funnel_id: z.uuid(),
      price: z.string().trim().min(1).max(40).optional(),
      gateway: z.enum(["razorpay", "payu", "cashfree", "instamojo", "stripe", "paypal"]).optional().describe("The checkout's payment gateway (the funnel's product); connect it first with connect_payment_gateway"),
      video_url: videoUrl.optional(),
      book_after_minutes: minutes.optional(),
      calendar_id: z.uuid().nullable().optional(),
      whatsapp_channel: channel.optional(),
      landing: z.object({ heading: z.string().max(200).optional(), subheading: z.string().max(600).nullable().optional(), cta_label: z.string().max(80).optional() }).optional(),
      popup: z.object({ heading: z.string().max(200).nullable().optional(), subheading: z.string().max(500).nullable().optional(), submit_label: z.string().max(60).optional(), success_message: z.string().max(1000).optional() }).optional(),
      player: z
        .object({
          heading: z.string().max(200).optional(),
          subheading: z.string().max(500).nullable().optional(),
          video_url: z.string().max(1000).nullable().optional().describe("null: use the funnel's video link"),
          unlock_minutes: z.number().min(0).max(600).nullable().optional().describe("Same as book_after_minutes (the funnel setting is the one source of truth for the Book button): a number sets it; the section keeps no value of its own"),
          cta_label: z.string().max(60).optional(),
          unlock_tag: z.string().max(50).nullable().optional().describe("Tag added when the button unlocks (starts the 'watched' automation); default fn-pvsl-watched"),
          locked_text: z.string().max(300).nullable().optional(),
          unlock_note: z
            .string()
            .max(200)
            .nullable()
            .optional()
            .describe('The line under the video until the button appears; {time} is the time left (m:ss), e.g. "Your call link unlocks in {time}". null resets it to the default ("Keep watching: the button to book your call appears in {time}."); "" hides it'),
          unlock_button_html: z
            .string()
            .max(20_000)
            .nullable()
            .optional()
            .describe(
              'Your own HTML and CSS for the button that appears when the video unlocks, instead of the default "Book your call", e.g. <a href="{href}" class="b">Book my call</a><style>.b{display:inline-block;padding:16px 32px;background:#16a34a;color:#fff;border-radius:999px}</style>. {href} becomes the buyer\'s booking link (the funnel\'s own domain, with their contact link so the booking form knows them; same tab). Drawn in its own shadow root: its CSS can\'t reach the page and the page\'s can\'t reach it. Scripts and on* handlers are removed. Sent to the browser only once the video unlocks. null or "" (or HTML without a working {href} link) shows the default button',
            ),
        })
        .optional(),
      qualifying_questions: bookingQuestionsSchema.optional().describe("Replaces the calendar's booking questions: [{ id (a-z0-9, ≤12), label, kind: text | long | choice, required, options (choice) }], up to 10"),
      stage_names: z.object({ registered: z.string().max(60).optional(), paid: z.string().max(60).optional(), watched: z.string().max(60).optional(), booked: z.string().max(60).optional() }).optional(),
      confirm_automation_changes: z.boolean().optional().describe("Only after the user agreed to the automation changes a previous call listed in needsConfirmation"),
    },
    async ({ sub_account_id, funnel_id, video_url, book_after_minutes, calendar_id, whatsapp_channel, landing, popup, player, qualifying_questions, stage_names, price, gateway, confirm_automation_changes }) => {
      const a = await admin(sub_account_id);
      const sub = a.scope.subAccountId;
      const res = await ctx
        .as((tx) =>
          updatePaidVsl(tx, a.scope, funnel_id, {
            price,
            gateway,
            videoUrl: video_url,
            bookAfterMinutes: book_after_minutes,
            calendarId: calendar_id,
            whatsappChannel: whatsapp_channel,
            landing: landing && { heading: landing.heading, subheading: landing.subheading, ctaLabel: landing.cta_label },
            popup: popup && { heading: popup.heading, subheading: popup.subheading, submitLabel: popup.submit_label, successMessage: popup.success_message },
            player: player && { heading: player.heading, subheading: player.subheading, videoUrl: player.video_url, unlockMinutes: player.unlock_minutes, ctaLabel: player.cta_label, unlockTag: player.unlock_tag, lockedText: player.locked_text, unlockNote: player.unlock_note, unlockButtonHtml: player.unlock_button_html },
            qualifyingQuestions: qualifying_questions,
            stageNames: stage_names,
          }, { confirmAutomationChanges: !!confirm_automation_changes }),
        )
        .catch((error: unknown) => {
          if (error instanceof AutomationChangesNeedConfirm) return error;
          throw error;
        });
      if (res instanceof AutomationChangesNeedConfirm) return { saved: false, needsConfirmation: true, automationChanges: res.changes, note: `${res.message} Nothing was saved. Show these to the user; call again with confirm_automation_changes: true only if they agree.` };
      if (!res.changed.length) throw new UserFacingError("Pass at least one thing to change.");
      return { changed: res.changed, liveNow: res.live, automations: res.automations, funnel: await overview(sub, funnel_id) };
    },
  );

  tool(
    "set_paid_vsl_followup",
    "The abandoned-payment follow-up of a Paid VSL funnel (admins): messages to people who filled in the pop-up form but didn't pay; it stops as soon as they pay. reminders replaces its messages: each one at after_minutes since they registered (in order), with an email (subject + body) and/or a WhatsApp message (sent when the funnel uses WhatsApp QR). Use {{contact.first_name}}, {{funnel.offer_link}} (the checkout) and {{funnel.price}}. enabled turns it on or off (on needs the funnel published).",
    {
      ...subArg,
      funnel_id: z.uuid(),
      enabled: z.boolean().optional(),
      reminders: z
        .array(z.object({ after_minutes: z.number().int().min(1).max(43200), email_subject: z.string().max(200).optional(), email_body: z.string().max(5000).optional(), whatsapp_text: z.string().max(1000).optional() }))
        .min(1)
        .max(8)
        .optional(),
    },
    async ({ sub_account_id, funnel_id, enabled, reminders }) => {
      const a = await admin(sub_account_id);
      const input: z.input<typeof followupInput> = { enabled, reminders: reminders?.map((r) => ({ afterMinutes: r.after_minutes, emailSubject: r.email_subject, emailBody: r.email_body, whatsappText: r.whatsapp_text })) };
      return ctx.as((tx) => setPaidVslFollowup(tx, a.scope.subAccountId, funnel_id, input));
    },
  );

  const paging = { limit: z.number().int().min(1).max(200).default(50), offset: z.number().int().min(0).default(0) };

  tool(
    "list_paid_vsl_leads",
    "A Paid VSL funnel's leads, newest first: everyone who filled in its pop-up form or bought its product, with their stage (registered → paid → watched → booked), payment, minutes watched and booking, plus counts per stage.",
    { ...subArg, funnel_id: z.uuid(), stage: z.enum(["registered", "paid", "watched", "booked"]).optional(), ...paging },
    async ({ sub_account_id, funnel_id, stage, limit, offset }) => {
      const a = await reader(sub_account_id);
      requireModuleAccess(a, "contacts");
      return ctx.as((tx) => paidVslLeads(tx, a.scope.subAccountId, funnel_id, { stage, limit, offset }));
    },
    { readOnly: true },
  );

  tool(
    "list_paid_vsl_payments",
    "A Paid VSL funnel's payments (orders for its product), newest first, amounts in rupees, with the paid count and total after refunds. status filters (paid, pending, failed, refunded).",
    { ...subArg, funnel_id: z.uuid(), status: z.enum(["paid", "pending", "failed", "refunded"]).optional(), ...paging },
    async ({ sub_account_id, funnel_id, status, limit, offset }) => {
      const a = await reader(sub_account_id);
      requireModuleAccess(a, "payments");
      return ctx.as((tx) => paidVslPayments(tx, a.scope.subAccountId, funnel_id, { status, limit, offset }));
    },
    { readOnly: true },
  );

  tool(
    "get_vsl_watch_progress",
    "How far people got in a Paid VSL funnel's video, most recent first: seconds actually watched (counted only while it played in view), where they are in the video, and when the Book button unlocked. contact_id narrows it to one person.",
    { ...subArg, funnel_id: z.uuid(), contact_id: z.uuid().optional(), ...paging },
    async ({ sub_account_id, funnel_id, contact_id, limit, offset }) => {
      const a = await reader(sub_account_id);
      return ctx.as((tx) => paidVslWatchProgress(tx, a.scope.subAccountId, funnel_id, { contactId: contact_id, limit, offset }));
    },
    { readOnly: true },
  );

}
