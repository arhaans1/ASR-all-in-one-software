import { newField, POPUP_FORM_FIELDS, type FormField } from "../form-schema";
import type { Section } from "../page-schema";
import { email, emailSeries, hi, move, notify, pageUrl, STOP_PAID, tag, untilCall, wait, whatsappQr } from "./helpers";
import type { FunnelTemplate, TemplateContext } from "./types";

/**
 * Call-booking funnels (scaffolds): long-form sales page or a short VSL page → application form →
 * booking page for qualified people, a "not a fit" page for the rest → confirmation.
 * The qualifying questions and the minimum-revenue disqualifier are configurable form fields with
 * placeholder options: no thresholds are hardcoded (set the disqualify rules on the form).
 */

/**
 * The application, in two steps: contact details first (the lead is saved as soon as they're
 * done, see the form's saveFirstStep), then placeholder qualifying questions.
 */
export const APPLICATION_FIELDS: FormField[] = [
  ...POPUP_FORM_FIELDS.filter((f) => f.kind !== "consent" && f.kind !== "hidden"),
  { ...newField("page_break", "q_intro"), label: "A few questions so we can prepare for your call" },
  { ...newField("text", "q_business"), label: "What's your business?", placeholder: "[e.g. dental clinic in Pune]", required: true },
  { ...newField("select", "q_revenue"), label: "Monthly revenue", options: ["[Range 1]", "[Range 2]", "[Range 3]", "[Range 4]"], required: true },
  { ...newField("textarea", "q_challenge"), label: "What's your biggest challenge right now?", required: true },
  { ...newField("radio", "q_timeline"), label: "When do you want to start?", options: ["Right away", "In the next 3 months", "Just exploring"], required: true },
  { ...newField("radio", "q_ready"), label: "If it's a fit, are you ready to invest in getting help?", options: ["Yes", "Maybe", "No"], required: true },
  { ...newField("consent", "consent"), required: true },
  ...POPUP_FORM_FIELDS.filter((f) => f.kind === "hidden"),
];

type Variant = { type: "long_form_call" | "vsl_call"; prefix: string; label: string };

function salesSections(v: Variant): Section[] {
  if (v.type === "vsl_call") {
    return [
      { type: "hero", eyebrow: "[For who, in a few words]", heading: "[Headline: the result you help people get]", subheading: "[Sub-headline: how, and how fast.]", ctaLabel: "Book a call", ctaHref: "#popup", secondaryCtaLabel: null, secondaryCtaHref: null, imageUrl: null, align: "center" },
      { type: "video", heading: null, subheading: "Watch this short video first.", videoUrl: "", ctaLabel: "Book your call", ctaHref: "#popup", ctaDelaySeconds: 120 },
      { type: "features", heading: "What clients get", subheading: null, items: [{ icon: "check", title: "[Proof point 1]", description: "[One sentence.]" }, { icon: "check", title: "[Proof point 2]", description: "[One sentence.]" }, { icon: "check", title: "[Proof point 3]", description: "[One sentence.]" }] },
    ];
  }
  return [
    { type: "hero", eyebrow: "[Who it's for]", heading: "[The big promise]", subheading: "[The result, and the time it takes.]", ctaLabel: "Apply for a call", ctaHref: "#popup", secondaryCtaLabel: null, secondaryCtaHref: null, imageUrl: null, align: "center" },
    { type: "text", heading: "[The problem]", body: "[Describe the problem in your client's words.]" },
    { type: "text", heading: "[Your story]", body: "[How you found the way through.]" },
    { type: "features", heading: "[Your method]", subheading: null, items: [{ icon: "sparkles", title: "[Step 1]", description: "[One sentence.]" }, { icon: "rocket", title: "[Step 2]", description: "[One sentence.]" }, { icon: "trophy", title: "[Step 3]", description: "[One sentence.]" }] },
    { type: "cta", heading: "[Ready to talk?]", subheading: null, ctaLabel: "Apply for a call", ctaHref: "#popup" },
    { type: "testimonials", heading: "Results", items: [{ quote: "[A real result.]", name: "[Client name]", role: null }] },
    { type: "text", heading: "Who it's for (and who it isn't)", body: "[It's for…]\n\n[It isn't for…]" },
    { type: "faq", heading: "Questions", items: [{ question: "[Common question]", answer: "[Answer]" }] },
    { type: "cta", heading: "[Final call to action]", subheading: null, ctaLabel: "Apply for a call", ctaHref: "#popup" },
  ];
}

function callFunnel(v: Variant): FunnelTemplate {
  const t = { started: `fn-${v.prefix}-started`, applied: `fn-${v.prefix}-applied`, booked: `fn-${v.prefix}-booked`, noShow: `fn-${v.prefix}-no-show`, done: `fn-${v.prefix}-call-done` };
  const short = v.type === "vsl_call";
  return {
    type: v.type,
    ready: true,
    defaults: () => ({ timezone: "Asia/Kolkata", whatsappChannel: "qr" }),
    tags: Object.values(t),
    pipeline: {
      stages: [
        { key: "applied", name: "Applied" },
        { key: "booked", name: "Call booked" },
        { key: "no_show", name: "No-show" },
        { key: "done", name: "Call done" },
        { key: "follow_up", name: "Follow-up" },
        { key: "won", name: "Won" },
        { key: "lost", name: "Lost" },
      ],
    },
    forms: [{ key: "application", name: "Application", fields: APPLICATION_FIELDS, submitLabel: "Continue to booking", successMessage: "Thanks! Pick a time on the next page.", tags: [t.applied], redirectStep: "booking", disqualifyStep: "not_a_fit", saveFirstStep: true, purpose: "application" }],
    steps: [
      { key: "sales", name: short ? "VSL page" : "Sales page", kind: "page", slugSuffix: "", page: () => ({ title: short ? "VSL page" : "Sales page", popupForm: "application", popup: { heading: "Apply for a call", subheading: "Takes 2 minutes." }, sections: salesSections(v) }) },
      {
        key: "booking",
        name: "Booking page",
        kind: "page",
        slugSuffix: "book",
        page: (ctx: TemplateContext) => ({ title: "Booking", sections: [{ type: "booking", heading: "Pick a time for your call", subheading: "[How long the call is and what you'll cover.]", calendarId: ctx.settings.calendarId || null }] }),
      },
      { key: "not_a_fit", name: "Not a fit page", kind: "page", slugSuffix: "not-a-fit", page: () => ({ title: "Not a fit", sections: [{ type: "text", heading: "Thanks for applying", body: "[Based on your answers, this isn't the right fit right now. Point them to a free resource instead.]" }] }) },
      {
        key: "confirmation",
        name: "Confirmation page",
        kind: "page",
        slugSuffix: "confirmed",
        page: () => ({
          title: "Confirmed",
          sections: [
            { type: "hero", eyebrow: "You're booked", heading: "Your call is booked. Here's how to prepare.", subheading: "[What to expect on the call.]", ctaLabel: "Join the WhatsApp group", ctaHref: "{{custom_values.whatsapp_group_link}}", secondaryCtaLabel: null, secondaryCtaHref: null, imageUrl: null, align: "center" },
            ...(short ? [{ type: "video", heading: "Watch before the call", subheading: null, videoUrl: "", ctaLabel: null, ctaHref: "", ctaDelaySeconds: 0 } as Section] : []),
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
            // Finishing the application (W1 takes over) or booking ends this one.
            exitOn: [{ type: "form_submitted" }, { type: "appointment_booked" }],
            steps: [
              tag("w0-tag", t.started),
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
        name: "W1 Applied, not booked: recovery",
        build: (ctx) => {
          const book = pageUrl(ctx, "booking");
          return {
          trigger: { type: "form_submitted", formId: ctx.ids.forms.application ?? null },
          exitOn: [{ type: "appointment_booked" }],
          steps: [
            tag("w1-tag", t.applied),
            ...move(ctx, "w1-deal", "applied"),
            notify("w1-notify", "New application: {{contact.name}}", "{{contact.name}} ({{contact.phone}}, {{contact.email}}) applied for a call."),
            email("w1-now", "Finish booking your call", `${hi}\n\nThanks for applying. Pick a time for your call here: ${book}`),
            ...whatsappQr(ctx.settings, "w1-now-wa", `${hi} thanks for applying! Pick a time for your call: ${book}`),
            ...(short
              ? emailSeries("w1-r", [1, 24, 48], (n) => `[Reminder ${n}] Your call isn't booked yet`, (n) => `${hi}\n\n[Short reminder ${n}.] ${book}`)
              : [
                  wait("w1-wait-15m", 15, "minutes"),
                  ...whatsappQr(ctx.settings, "w1-15m-wa", `${hi} just checking you found a time? ${book}`),
                  ...emailSeries("w1-r", [2, 24, 72, 168], (n) => `[Reminder ${n}] Your call isn't booked yet`, (n) => `${hi}\n\n[Reminder ${n}.] ${book}`),
                ]),
          ],
        };
        },
      },
      {
        key: "booked",
        name: "W2 Booked: prep before the call",
        build: (ctx) => ({
          trigger: { type: "appointment_booked", calendarId: ctx.settings.calendarId || null },
          steps: [
            tag("w2-tag", t.booked),
            ...move(ctx, "w2-deal", "booked", false, { back: true }),
            untilCall(ctx, "w2-wait-24h", 1, "days"),
            email("w2-prep", "Before our call tomorrow", `${hi}\n\n[Prep content: what to think about, what to bring.]`),
          ],
        }),
      },
      {
        key: "no_show",
        name: "W3 No-show: rebook",
        build: (ctx) => {
          const book = pageUrl(ctx, "booking");
          return {
          trigger: { type: "appointment_no_show", calendarId: ctx.settings.calendarId || null },
          exitOn: [{ type: "appointment_booked" }],
          steps: [
            tag("w3-tag", t.noShow),
            ...move(ctx, "w3-deal", "no_show", false),
            wait("w3-wait-5m", 5, "minutes"),
            ...whatsappQr(ctx.settings, "w3-5m-wa", `${hi} we missed you on the call. Want to pick a new time? ${book}`),
            email("w3-5m", "We missed you", `${hi}\n\nNo problem, pick a new time here: ${book}`),
            ...emailSeries("w3-r", [24, 72, 168], (n) => `[Rebook ${n}] Still want to talk?`, (n) => `${hi}\n\n[Rebook reminder ${n}.] ${book}`),
          ],
        };
        },
      },
      {
        key: "done",
        name: "W4 Call done: follow-up",
        build: (ctx) => ({
          trigger: { type: "appointment_completed", calendarId: ctx.settings.calendarId || null },
          exitOn: STOP_PAID,
          steps: [
            tag("w4-tag", t.done),
            ...move(ctx, "w4-deal", "done", false),
            ...emailSeries("w4-f", [24, 72, 168], (n) => `[Follow-up ${n}] Next steps`, (n) => `${hi}\n\n[Follow-up ${n} after the call.] Start here: {{funnel.offer_link}}`),
          ],
        }),
      },
      {
        key: "won",
        name: "W5 Paid: mark won",
        build: (ctx) => ({ trigger: { type: "order_paid", productId: ctx.settings.offerProductId || null }, steps: [...move(ctx, "w5-deal", "won", false)] }),
      },
    ],
    checklist: ({ settings: s }) => [
      { key: "calendar", label: "Pick the booking calendar in settings", detail: "Then open the booking page and choose it in the booking section.", done: s.calendarId !== "" },
      { key: "questions", label: "Edit the qualifying questions and revenue ranges", detail: "Forms → Application. The options are placeholders." },
      { key: "disqualify", label: "Set who is not a fit (disqualify rules)", detail: "Forms → Application → Disqualify, e.g. the lowest revenue range. Nothing is disqualified until you set it." },
      { key: "reminders", label: "Turn on the calendar's own reminders (2 h and 30 min before)", detail: "Calendars → reminders, so they aren't duplicated here." },
      { key: "offer", label: "Add the payment link (offer link) for after the call", done: s.offerLink !== "" },
      { key: "no_show_trigger", label: "After each call, mark it Completed or No-show", detail: "Calendars → Appointments. That starts W4 (call done) or W3 (no-show) and tags the contact." },
      { key: "multi_step", label: "Two-step application: check step 1 and the questions", detail: "The lead is saved after step 1 (name, phone, email), so W0 can follow up if they don't finish. Turn it off in Forms → Application → Lead quality." },
      { key: "copy", label: "Replace the placeholder copy", detail: "Pages: [square brackets]. Messages: [EDIT]." },
      { key: "publish", label: "Publish the funnel" },
    ],
  };
}

/** The long-form sales letter's sections ("Apply for a call" opens the application), also used by the paid long-form funnel. */
export const longFormSalesSections = (): Section[] => salesSections({ type: "long_form_call", prefix: "lf", label: "Long-form call booking" });

export const longFormCall = callFunnel({ type: "long_form_call", prefix: "lf", label: "Long-form call booking" });
export const vslCall = callFunnel({ type: "vsl_call", prefix: "vsl", label: "VSL call booking" });
