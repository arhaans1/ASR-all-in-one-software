import { isGoogleDriveLink } from "../course-video";
import { formatWatchDelay } from "../funnel-settings";
import { POPUP_FORM_FIELDS } from "../form-schema";
import { email, emailSeries, hi, move, notify, pageUrl, STOP_PAID, tag, untilCall, wait, whatsappQr } from "./helpers";
import type { FunnelTemplate } from "./types";

/**
 * Paid VSL call booking (docs/FUNNELS.md "Paid VSL call booking"): a page whose button opens a pop-up form (name,
 * WhatsApp number, email) → a small payment (₹99 by default, the product is made with the funnel) → a locked watch
 * page (only buyers, or their own emailed link; no seeking or speed change, pauses when the tab is hidden) → a "Book
 * your call" button once they've actually watched the minutes set in the funnel settings → the booking page.
 * Pipeline: Registered → Paid → Watched → Booked.
 */

export const PAID_VSL_TAGS = { registered: "fn-pvsl-registered", paid: "fn-pvsl-paid", watched: "fn-pvsl-watched", booked: "fn-pvsl-booked", noShow: "fn-pvsl-no-show" } as const;
const T = PAID_VSL_TAGS;

export const paidVslCall: FunnelTemplate = {
  type: "paid_vsl_call",
  ready: true,
  defaults: () => ({ timezone: "Asia/Kolkata", whatsappChannel: "qr", price: "₹99", bookAfterMinutes: 10 }),
  tags: Object.values(T),
  pipeline: {
    stages: [
      { key: "registered", name: "Registered" },
      { key: "paid", name: "Paid" },
      { key: "watched", name: "Watched" },
      { key: "booked", name: "Booked" },
    ],
  },
  product: { name: (ctx) => `${ctx.funnelName}: video access`, redirectStep: "watch" },
  forms: [
    {
      key: "registration",
      name: "Registration",
      fields: POPUP_FORM_FIELDS,
      submitLabel: "Continue to payment",
      successMessage: "Thanks! Taking you to the payment page…",
      tags: [T.registered],
      redirectSetting: "offerLink",
      redirectStep: "watch",
    },
  ],
  steps: [
    {
      key: "sales",
      name: "Registration page",
      kind: "page",
      slugSuffix: "",
      page: () => ({
        title: "Registration page",
        popupForm: "registration",
        popup: { heading: "Watch the full video for {{funnel.price | ₹99}}", subheading: "Enter your details, then pay on the next page." },
        sections: [
          {
            type: "hero",
            eyebrow: "[Who it's for, in a few words]",
            heading: "[Headline: the result you help people get]",
            subheading: "[What they'll learn in the video, and why it's only {{funnel.price | ₹99}}.]",
            ctaLabel: "Watch now for {{funnel.price | ₹99}}",
            ctaHref: "#popup",
            secondaryCtaLabel: null,
            secondaryCtaHref: null,
            imageUrl: null,
            align: "center",
          },
          {
            type: "features",
            heading: "In this video",
            subheading: null,
            items: [
              { icon: "check", title: "[Point 1]", description: "[One sentence.]" },
              { icon: "zap", title: "[Point 2]", description: "[One sentence.]" },
              { icon: "trophy", title: "[Point 3]", description: "[One sentence.]" },
            ],
          },
          { type: "testimonials", heading: "What people say", items: [{ quote: "[A real result.]", name: "[Client name]", role: null }] },
          { type: "faq", heading: "Questions", items: [{ question: "Why do I pay {{funnel.price | ₹99}}?", answer: "[Your reason.]" }, { question: "What happens after I watch?", answer: "[You can book a call with us to talk about your situation.]" }] },
          { type: "cta", heading: "[Ready to watch?]", subheading: null, ctaLabel: "Watch now for {{funnel.price | ₹99}}", ctaHref: "#popup" },
        ],
      }),
    },
    { key: "checkout", name: "Checkout", kind: "checkout", url: "{{funnel.offer_link}}" },
    {
      key: "watch",
      name: "Watch page (locked video)",
      kind: "page",
      slugSuffix: "watch",
      page: () => ({
        title: "Watch page",
        sections: [
          {
            type: "vsl_watch",
            heading: "[Welcome! Watch this before you book your call]",
            subheading: "The \"Book your call\" button appears after you've watched the video.",
            videoUrl: "{{funnel.video_url}}",
            unlockMinutes: null,
            ctaLabel: "Book your call",
            ctaHref: "{{step.booking}}",
            unlockTag: T.watched,
            lockedText: "This video is for people who registered. Open the link in your email to watch.",
          },
        ],
      }),
    },
    {
      key: "booking",
      name: "Booking page",
      kind: "page",
      slugSuffix: "book",
      page: (ctx) => ({ title: "Booking", sections: [{ type: "booking", heading: "Pick a time for your call", subheading: "[How long the call is and what you'll cover.]", calendarId: ctx.settings.calendarId || null }] }),
    },
    {
      key: "confirmation",
      name: "Confirmation page",
      kind: "page",
      slugSuffix: "confirmed",
      page: () => ({
        title: "Confirmed",
        sections: [
          { type: "text", heading: "Your call is booked. Here's how to prepare.", body: "[What to expect on the call.]" },
          { type: "text", heading: "Before the call", body: "1. [Prep step 1]\n\n2. [Prep step 2]\n\n3. [Prep step 3]" },
        ],
      }),
    },
  ],
  workflows: [
    {
      key: "registered",
      name: "W1 Registered, payment not finished: reminders",
      build: (ctx) => ({
        trigger: { type: "form_submitted", formId: ctx.ids.forms.registration ?? null },
        exitOn: STOP_PAID,
        steps: [
          tag("w1-tag", T.registered),
          ...move(ctx, "w1-deal", "registered"),
          wait("w1-wait-15m", 15, "minutes"),
          email("w1-15m", "Your video isn't unlocked yet", `${hi}\n\nYou registered but the payment didn't go through. Finish here and watch straight away: {{funnel.offer_link}}`),
          ...whatsappQr(ctx.settings, "w1-15m-wa", `${hi} your payment didn't go through. Finish here and watch straight away: {{funnel.offer_link}}`),
          wait("w1-wait-2h", 105, "minutes"),
          email("w1-2h", "Still want to watch?", `${hi}\n\n[A short reminder of what the video covers.] {{funnel.offer_link}}`),
          wait("w1-wait-24h", 22, "hours"),
          email("w1-24h", "[Reminder subject]", `${hi}\n\n[Reminder with a testimonial.] {{funnel.offer_link}}`),
          ...whatsappQr(ctx.settings, "w1-24h-wa", `${hi} a reminder: you can still watch the video for {{funnel.price}}: {{funnel.offer_link}}`),
          wait("w1-wait-3d", 2, "days"),
          email("w1-3d", "Last reminder", `${hi}\n\n[Final reminder.] {{funnel.offer_link}}`),
        ],
      }),
    },
    {
      key: "paid",
      name: "W2 Paid: send the watch link",
      build: (ctx) => ({
        trigger: { type: "order_paid", productId: ctx.settings.offerProductId || null },
        exitOn: [{ type: "tag_added", tag: T.watched }, { type: "appointment_booked" }],
        steps: [
          tag("w2-tag", T.paid),
          // The paid stage is "Paid", not "Won": the payment wins the deal (with the order's amount).
          ...move(ctx, "w2-deal", "paid", true, { markWon: true }),
          email("w2-link", "Your video is ready", `${hi}\n\nThanks for your payment! Watch the video here (this link is just for you): {{funnel.watch_link}}\n\nAfter the video you can book your call.`),
          ...whatsappQr(ctx.settings, "w2-link-wa", `${hi} thanks for your payment! Watch the video here: {{funnel.watch_link}}`),
          ...emailSeries("w2-r", [3, 24, 72], (n) => `[Reminder ${n}] Have you watched the video?`, (n) => `${hi}\n\n[Reminder ${n}.] Pick up where you left off: {{funnel.watch_link}}`),
        ],
      }),
    },
    {
      key: "watched",
      name: "W3 Watched: book your call",
      build: (ctx) => {
        const book = pageUrl(ctx, "booking");
        return {
          trigger: { type: "tag_added", tag: T.watched },
          exitOn: [{ type: "appointment_booked" }],
          steps: [
            ...move(ctx, "w3-deal", "watched", false),
            notify("w3-notify", "Watched the VSL: {{contact.name}}", "{{contact.name}} ({{contact.phone}}, {{contact.email}}) watched the video and can book a call now."),
            wait("w3-wait-15m", 15, "minutes"),
            email("w3-15m", "Book your call", `${hi}\n\nThanks for watching! Pick a time for your call here: ${book}`),
            ...whatsappQr(ctx.settings, "w3-15m-wa", `${hi} thanks for watching! Pick a time for your call: ${book}`),
            ...emailSeries("w3-r", [24, 72, 168], (n) => `[Reminder ${n}] Your call isn't booked yet`, (n) => `${hi}\n\n[Reminder ${n}.] ${book}`),
          ],
        };
      },
    },
    {
      key: "booked",
      name: "W4 Booked: prep before the call",
      build: (ctx) => ({
        trigger: { type: "appointment_booked", calendarId: ctx.settings.calendarId || null },
        steps: [
          tag("w4-tag", T.booked),
          ...move(ctx, "w4-deal", "booked", false),
          email("w4-confirm", "Your call is booked", `${hi}\n\nYour call is booked for {{appointment.start_time}}. [What to prepare.]`),
          ...whatsappQr(ctx.settings, "w4-confirm-wa", `${hi} your call is booked for {{appointment.start_time}}. See you then!`),
          untilCall(ctx, "w4-wait-24h", 1, "days"),
          email("w4-prep", "Before our call tomorrow", `${hi}\n\n[Prep content: what to think about, what to bring.]`),
          untilCall(ctx, "w4-wait-1h", 1, "hours"),
          ...whatsappQr(ctx.settings, "w4-1h-wa", `${hi} our call starts in about an hour: {{appointment.meeting_location}}`),
        ],
      }),
    },
    {
      key: "no_show",
      name: "W5 No-show: rebook",
      build: (ctx) => {
        const book = pageUrl(ctx, "booking");
        return {
          trigger: { type: "appointment_no_show", calendarId: ctx.settings.calendarId || null },
          exitOn: [{ type: "appointment_booked" }],
          steps: [
            tag("w5-tag", T.noShow),
            wait("w5-wait-5m", 5, "minutes"),
            ...whatsappQr(ctx.settings, "w5-5m-wa", `${hi} we missed you on the call. Want to pick a new time? ${book}`),
            email("w5-5m", "We missed you", `${hi}\n\nNo problem, pick a new time here: ${book}`),
            ...emailSeries("w5-r", [24, 72], (n) => `[Rebook ${n}] Still want to talk?`, (n) => `${hi}\n\n[Rebook reminder ${n}.] ${book}`),
          ],
        };
      },
    },
  ],
  checklist: ({ settings: s }) => [
    isGoogleDriveLink(s.videoUrl)
      ? { key: "video", label: "Replace the Google Drive video", detail: "Funnel settings → Video link: pick a video with Add from Library, or paste a YouTube (unlisted) or Vimeo link. Google limits how often a Drive file can be played, so buyers can get stuck.", done: false }
      : { key: "video", label: "Add the video (Library, YouTube unlisted or Vimeo)", detail: "Funnel settings → Video link. It plays on the watch page with no seeking or speed change.", done: s.videoUrl !== "" },
    { key: "minutes", label: `"Book your call" appears after ${formatWatchDelay(s.bookAfterMinutes)} of watching`, detail: "Watch page → the locked video section's settings → Show the button after (minutes like 10 or 0.5, or m:ss like 1:30). It's the funnel's one setting (also book_after_minutes in MCP). Counts time actually watched, and remembers where they got to.", done: true },
    { key: "razorpay", label: "Connect your payment gateway (Payments → Connect)", detail: "The checkout uses your own account: Razorpay, PayU, Cashfree, Instamojo, Stripe or PayPal (PayPal can't take INR). The funnel's product switches to the gateway you connect; the checkout shows which one, or says it can't take orders yet." },
    { key: "product", label: `Check the ${s.price || "₹99"} product in Payments`, detail: "The funnel made it; it goes on sale when you publish. After paying, buyers go straight to the watch page.", done: s.offerProductId !== "" },
    { key: "calendar", label: "Pick the booking calendar in settings", detail: "Then open the booking page and choose it in the booking section.", done: s.calendarId !== "" },
    { key: "questions", label: "Add your qualifying questions to the calendar", detail: "Calendars → the calendar → Booking questions. People answer them when they book." },
    { key: "reminders", label: "Turn on the calendar's own reminders (2 h and 30 min before)", detail: "Calendars → reminders, so they aren't duplicated here." },
    { key: "copy", label: "Replace the placeholder copy", detail: "Pages: [square brackets]. Messages: [EDIT]." },
    { key: "publish", label: "Publish the funnel" },
  ],
};
