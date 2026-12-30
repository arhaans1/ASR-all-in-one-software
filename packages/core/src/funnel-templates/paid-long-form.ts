import { APPLICATION_FIELDS, longFormSalesSections } from "./call-booking";
import { email, emailSeries, hi, move, notify, pageUrl, STOP_PAID, tag, untilCall, wait, whatsappQr } from "./helpers";
import type { FunnelTemplate } from "./types";

/**
 * Paid long-form call booking (docs/FUNNELS.md "Paid long-form call booking"): the long-form sales letter → the
 * application (two steps, qualifying questions; people who aren't a fit go to the "Not a fit" page) → a checkout, so
 * they pay before the call (₹499 by default; the product is made with the funnel and goes on sale when it's published)
 * → after paying, the booking page → the confirmation page. Pipeline: Applied → Paid → Call booked → Call done.
 */

export const PAID_LONG_FORM_TAGS = { started: "fn-plf-started", applied: "fn-plf-applied", paid: "fn-plf-paid", booked: "fn-plf-booked", noShow: "fn-plf-no-show", done: "fn-plf-call-done" } as const;
const T = PAID_LONG_FORM_TAGS;

export const paidLongFormCall: FunnelTemplate = {
  type: "paid_long_form_call",
  ready: true,
  defaults: () => ({ timezone: "Asia/Kolkata", whatsappChannel: "qr", price: "₹499" }),
  tags: Object.values(T),
  pipeline: {
    stages: [
      { key: "applied", name: "Applied" },
      { key: "paid", name: "Paid" },
      { key: "booked", name: "Call booked" },
      { key: "no_show", name: "No-show" },
      { key: "done", name: "Call done" },
      { key: "follow_up", name: "Follow-up" },
      { key: "won", name: "Won" },
      { key: "lost", name: "Lost" },
    ],
  },
  // After paying, buyers go straight to the booking page.
  product: { name: (ctx) => `${ctx.funnelName}: call booking`, redirectStep: "booking" },
  forms: [
    {
      key: "application",
      name: "Application",
      fields: APPLICATION_FIELDS,
      submitLabel: "Continue to payment",
      successMessage: "Thanks! Taking you to the payment page…",
      tags: [T.applied],
      redirectSetting: "offerLink",
      redirectStep: "booking",
      disqualifyStep: "not_a_fit",
      saveFirstStep: true,
      purpose: "application",
    },
  ],
  steps: [
    { key: "sales", name: "Sales letter", kind: "page", slugSuffix: "", page: () => ({ title: "Sales letter", popupForm: "application", popup: { heading: "Apply for a call", subheading: "Takes 2 minutes. You book your time after the payment." }, sections: longFormSalesSections() }) },
    { key: "checkout", name: "Checkout", kind: "checkout", url: "{{funnel.offer_link}}" },
    {
      key: "booking",
      name: "Booking page",
      kind: "page",
      slugSuffix: "book",
      page: (ctx) => ({ title: "Booking", sections: [{ type: "booking", heading: "Thanks for your payment. Pick a time for your call", subheading: "[How long the call is and what you'll cover.]", calendarId: ctx.settings.calendarId || null }] }),
    },
    { key: "not_a_fit", name: "Not a fit page", kind: "page", slugSuffix: "not-a-fit", page: () => ({ title: "Not a fit", sections: [{ type: "text", heading: "Thanks for applying", body: "[Based on your answers, this isn't the right fit right now. Point them to a free resource instead.]" }] }) },
    {
      key: "confirmation",
      name: "Thank-you page",
      kind: "page",
      slugSuffix: "confirmed",
      page: () => ({
        title: "Confirmed",
        sections: [
          { type: "hero", eyebrow: "You're booked", heading: "Your call is booked. Here's how to prepare.", subheading: "[What to expect on the call.]", ctaLabel: "Join the WhatsApp group", ctaHref: "{{custom_values.whatsapp_group_link}}", secondaryCtaLabel: null, secondaryCtaHref: null, imageUrl: null, align: "center" },
          { type: "text", heading: "Before the call", body: "1. [Prep step 1]\n\n2. [Prep step 2]\n\n3. [Prep step 3]" },
        ],
      }),
    },
  ],
  workflows: [
    {
      key: "started",
      name: "W0 Started the application, didn't finish",
      build: (ctx) => {
        const apply = pageUrl(ctx, "sales");
        return {
          trigger: { type: "form_started", formId: ctx.ids.forms.application ?? null },
          exitOn: [{ type: "form_submitted" }, { type: "order_paid" }],
          steps: [
            tag("w0-tag", T.started),
            wait("w0-wait-20m", 20, "minutes"),
            ...whatsappQr(ctx.settings, "w0-20m-wa", `${hi} looks like your application didn't go through. It takes 2 minutes to finish: ${apply}`),
            email("w0-20m", "Finish your application", `${hi}\n\nYou started applying for a call but didn't finish. [EDIT] It takes 2 minutes: ${apply}`),
            ...emailSeries("w0-r", [24, 72], (n) => `[Reminder ${n}] Your application isn't finished`, (n) => `${hi}\n\n[EDIT reminder ${n}.] ${apply}`),
          ],
        };
      },
    },
    {
      key: "applied",
      name: "W1 Applied, not paid: payment reminders",
      build: (ctx) => ({
        trigger: { type: "form_submitted", formId: ctx.ids.forms.application ?? null },
        exitOn: STOP_PAID,
        steps: [
          tag("w1-tag", T.applied),
          ...move(ctx, "w1-deal", "applied"),
          notify("w1-notify", "New application: {{contact.name}}", "{{contact.name}} ({{contact.phone}}, {{contact.email}}) applied for a call and is on the payment page."),
          wait("w1-wait-15m", 15, "minutes"),
          email("w1-15m", "Your call isn't booked yet", `${hi}\n\nThanks for applying! Finish the payment and pick a time for your call: {{funnel.offer_link}}`),
          ...whatsappQr(ctx.settings, "w1-15m-wa", `${hi} thanks for applying! Finish the payment and pick a time for your call: {{funnel.offer_link}}`),
          ...emailSeries("w1-r", [2, 24, 72], (n) => `[Reminder ${n}] Your call isn't booked yet`, (n) => `${hi}\n\n[Reminder ${n}: why the call is worth it.] {{funnel.offer_link}}`),
        ],
      }),
    },
    {
      key: "paid",
      name: "W2 Paid, not booked: book your call",
      build: (ctx) => {
        const book = pageUrl(ctx, "booking");
        return {
          trigger: { type: "order_paid", productId: ctx.settings.offerProductId || null },
          exitOn: [{ type: "appointment_booked" }],
          steps: [
            tag("w2-tag", T.paid),
            ...move(ctx, "w2-deal", "paid"),
            notify("w2-notify", "Paid for a call: {{contact.name}}", "{{contact.name}} ({{contact.phone}}, {{contact.email}}) paid and can book a call now."),
            wait("w2-wait-15m", 15, "minutes"),
            email("w2-15m", "Pick a time for your call", `${hi}\n\nThanks for your payment! If you haven't picked a time yet, do it here: ${book}`),
            ...whatsappQr(ctx.settings, "w2-15m-wa", `${hi} thanks for your payment! Pick a time for your call: ${book}`),
            ...emailSeries("w2-r", [24, 72], (n) => `[Reminder ${n}] Your call isn't booked yet`, (n) => `${hi}\n\n[Reminder ${n}.] ${book}`),
          ],
        };
      },
    },
    {
      key: "booked",
      name: "W3 Booked: prep before the call",
      build: (ctx) => ({
        trigger: { type: "appointment_booked", calendarId: ctx.settings.calendarId || null },
        steps: [
          tag("w3-tag", T.booked),
          ...move(ctx, "w3-deal", "booked", false, { back: true }),
          email("w3-confirm", "Your call is booked", `${hi}\n\nYour call is booked for {{appointment.start_time}}. [What to prepare.]`),
          untilCall(ctx, "w3-wait-24h", 1, "days"),
          email("w3-prep", "Before our call tomorrow", `${hi}\n\n[Prep content: what to think about, what to bring.]`),
          untilCall(ctx, "w3-wait-1h", 1, "hours"),
          ...whatsappQr(ctx.settings, "w3-1h-wa", `${hi} our call starts in about an hour: {{appointment.meeting_location}}`),
        ],
      }),
    },
    {
      key: "no_show",
      name: "W4 No-show: rebook",
      build: (ctx) => {
        const book = pageUrl(ctx, "booking");
        return {
          trigger: { type: "appointment_no_show", calendarId: ctx.settings.calendarId || null },
          exitOn: [{ type: "appointment_booked" }],
          steps: [
            tag("w4-tag", T.noShow),
            ...move(ctx, "w4-deal", "no_show", false),
            wait("w4-wait-5m", 5, "minutes"),
            ...whatsappQr(ctx.settings, "w4-5m-wa", `${hi} we missed you on the call. Your payment still covers it: pick a new time here ${book}`),
            email("w4-5m", "We missed you", `${hi}\n\nNo problem, your payment still covers the call. Pick a new time here: ${book}`),
            ...emailSeries("w4-r", [24, 72], (n) => `[Rebook ${n}] Still want to talk?`, (n) => `${hi}\n\n[Rebook reminder ${n}.] ${book}`),
          ],
        };
      },
    },
    {
      key: "done",
      name: "W5 Call done: follow-up",
      build: (ctx) => ({
        trigger: { type: "appointment_completed", calendarId: ctx.settings.calendarId || null },
        steps: [
          tag("w5-tag", T.done),
          ...move(ctx, "w5-deal", "done", false),
          ...emailSeries("w5-f", [24, 72, 168], (n) => `[Follow-up ${n}] Next steps`, (n) => `${hi}\n\n[Follow-up ${n} after the call, with the link to your offer.]`),
        ],
      }),
    },
  ],
  checklist: ({ settings: s }) => [
    { key: "razorpay", label: "Connect your payment gateway (Payments → Connect)", detail: "The checkout uses your own account: Razorpay, PayU, Cashfree, Instamojo, Stripe or PayPal (PayPal can't take INR). The funnel's product switches to the gateway you connect; the checkout shows which one, or says it can't take orders yet." },
    { key: "product", label: `Check the ${s.price || "₹499"} call booking product in Payments`, detail: "The funnel made it; it goes on sale when you publish. After paying, buyers go straight to the booking page.", done: s.offerProductId !== "" },
    { key: "calendar", label: "Pick the booking calendar in settings", detail: "Then open the booking page and choose it in the booking section. Only people who paid are sent to it.", done: s.calendarId !== "" },
    { key: "questions", label: "Edit the qualifying questions and revenue ranges", detail: "Forms → Application. The options are placeholders." },
    { key: "disqualify", label: "Set who is not a fit (disqualify rules)", detail: "Forms → Application → Disqualify, e.g. the lowest revenue range. They go to the Not a fit page and never reach the payment. Nothing is disqualified until you set it." },
    { key: "reminders", label: "Turn on the calendar's own reminders (2 h and 30 min before)", detail: "Calendars → reminders, so they aren't duplicated here." },
    { key: "no_show_trigger", label: "After each call, mark it Completed or No-show", detail: "Calendars → Appointments. That starts W5 (call done) or W4 (no-show) and tags the contact." },
    { key: "copy", label: "Replace the placeholder copy", detail: "Pages: [square brackets]. Messages: [EDIT]." },
    { key: "publish", label: "Publish the funnel" },
  ],
};
