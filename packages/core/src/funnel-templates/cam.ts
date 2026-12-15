import { newField, POPUP_FORM_FIELDS, type FormField } from "../form-schema";
import { email, emailSeries, hi, move, notify, pageUrl, STOP_PAID, tag, untilCall, wait, whatsappQr } from "./helpers";
import type { FunnelTemplate } from "./types";

/**
 * CAM (scaffold): course sales page (₹699 by default) → opt-in popup → checkout → welcome page.
 * Buyers get onboarding emails; the assessment call unlocks after module 3 with a 3-day window to
 * book (it starts when the student completes module 3 of their course; previously the unlock waited a set number of days after
 * purchase and the checklist says so). Then assessment → booking → thank-you, with call follow-ups.
 */

const TAG = { lead: "fn-cam-lead", buyer: "fn-cam-buyer", unlocked: "fn-cam-assessment-unlocked", noShow: "fn-cam-no-show", done: "fn-cam-call-done" } as const;

const ASSESSMENT_FIELDS: FormField[] = [
  ...POPUP_FORM_FIELDS.filter((f) => f.kind === "first_name" || f.kind === "email" || f.kind === "phone"),
  { ...newField("radio", "a1"), label: "[Assessment question 1]", options: ["[Answer A]", "[Answer B]", "[Answer C]"], required: true },
  { ...newField("radio", "a2"), label: "[Assessment question 2]", options: ["[Answer A]", "[Answer B]", "[Answer C]"], required: true },
  { ...newField("radio", "a3"), label: "[Assessment question 3]", options: ["[Answer A]", "[Answer B]", "[Answer C]"], required: true },
  { ...newField("radio", "a4"), label: "[Assessment question 4]", options: ["[Answer A]", "[Answer B]", "[Answer C]"], required: true },
];

export const cam: FunnelTemplate = {
  type: "cam",
  ready: true,
  defaults: () => ({ timezone: "Asia/Kolkata", whatsappChannel: "qr", price: "₹699" }),
  tags: Object.values(TAG),
  pipeline: {
    stages: [
      { key: "lead", name: "Lead" },
      { key: "buyer", name: "Bought course" },
      { key: "unlocked", name: "Assessment unlocked" },
      { key: "booked", name: "Call booked" },
      { key: "no_show", name: "No-show" },
      { key: "done", name: "Call done" },
      { key: "won", name: "Won" },
      { key: "lost", name: "Lost" },
    ],
  },
  forms: [
    { key: "optin", name: "Course opt-in", fields: POPUP_FORM_FIELDS, submitLabel: "Continue to payment", successMessage: "Thanks! Taking you to the payment page…", tags: [TAG.lead], redirectSetting: "offerLink", redirectStep: "welcome" },
    { key: "assessment", name: "Personal assessment", fields: ASSESSMENT_FIELDS, submitLabel: "See my result and book my call", successMessage: "Thanks! Pick a time for your call.", tags: [], redirectStep: "booking", purpose: "application" },
  ],
  steps: [
    {
      key: "sales",
      name: "Course sales page",
      kind: "page",
      slugSuffix: "",
      page: () => ({
        title: "Sales page",
        popupForm: "optin",
        popup: { heading: "Get the course for {{funnel.price | ₹699}}", subheading: "Enter your details, then pay on the next page." },
        sections: [
          { type: "hero", eyebrow: "[Course name]", heading: "[The transformation the course gives]", subheading: "[Who it's for and how fast.] Just {{funnel.price | ₹699}}.", ctaLabel: "Get the course", ctaHref: "#popup", secondaryCtaLabel: null, secondaryCtaHref: null, imageUrl: null, align: "center" },
          { type: "video", heading: null, subheading: "[Optional: a short video sales letter]", videoUrl: "", ctaLabel: "Get the course", ctaHref: "#popup", ctaDelaySeconds: 0 },
          { type: "features", heading: "What's inside", subheading: null, items: [{ icon: "check", title: "[Module 1]", description: "[One sentence.]" }, { icon: "check", title: "[Module 2]", description: "[One sentence.]" }, { icon: "check", title: "[Module 3]", description: "[One sentence.] Unlocks your personal assessment call." }] },
          { type: "testimonials", heading: "What students say", items: [{ quote: "[A real testimonial.]", name: "[Student name]", role: null }] },
          { type: "pricing", heading: "Join today", subheading: null, plans: [{ name: "[Course name]", price: "{{funnel.price | ₹699}}", period: null, features: ["[Module list]", "Community access", "Personal assessment call after module 3"], ctaLabel: "Get the course", ctaHref: "#popup", highlighted: true }] },
          { type: "faq", heading: "Questions", items: [{ question: "[Common question]", answer: "[Answer]" }] },
        ],
      }),
    },
    { key: "checkout", name: "Checkout", kind: "checkout", url: "{{funnel.offer_link}}" },
    {
      key: "welcome",
      name: "Welcome page",
      kind: "page",
      slugSuffix: "welcome",
      page: () => ({
        title: "Welcome",
        sections: [
          { type: "hero", eyebrow: "You're in", heading: "Welcome! Here's how to start.", subheading: "[Your login is in your email.] Join the WhatsApp group for updates.", ctaLabel: "Join the WhatsApp group", ctaHref: "{{custom_values.whatsapp_group_link}}", secondaryCtaLabel: null, secondaryCtaHref: null, imageUrl: null, align: "center" },
          { type: "text", heading: "Your first steps", body: "1. Log in to the course: [course login link]\n\n2. Join the community: [community link]\n\n3. Finish module 3 to unlock your personal assessment call." },
        ],
      }),
    },
    { key: "assessment", name: "Personal assessment", kind: "page", slugSuffix: "assessment", page: (ctx) => ({ title: "Assessment", sections: [{ type: "form", heading: "Your personal assessment", subheading: "[A few questions so your call is about you.]", formId: ctx.ids.forms.assessment ?? null }] }) },
    { key: "booking", name: "Booking page", kind: "page", slugSuffix: "book", page: (ctx) => ({ title: "Booking", sections: [{ type: "booking", heading: "Book your assessment call", subheading: "[What the call covers.]", calendarId: ctx.settings.calendarId || null }] }) },
    { key: "thank_you", name: "Thank-you page", kind: "page", slugSuffix: "booked", page: () => ({ title: "Booked", sections: [{ type: "text", heading: "Your call is booked", body: "[What to expect and how to prepare.]" }] }) },
  ],
  workflows: [
    {
      key: "recovery",
      name: "W1 Lead recovery (15 touches over 2 weeks)",
      build: (ctx) => ({
        trigger: { type: "form_submitted", formId: ctx.ids.forms.optin ?? null },
        exitOn: STOP_PAID,
        steps: [
          tag("w1-tag", TAG.lead),
          ...move(ctx, "w1-deal", "lead"),
          ...emailSeries(
            "w1-r",
            [0.25, 2, 24, 48, 72, 96, 120, 144, 168, 192, 216, 240, 264, 288, 336],
            (n) => `[Recovery ${n}] [Subject]`,
            (n) => `${hi}\n\n[Recovery email ${n}: one reason to start the course.]\n\n{{funnel.offer_link}}`,
            (n) => ([1, 3, 7, 15].includes(n) ? whatsappQr(ctx.settings, `w1-wa${n}`, `${hi} [WhatsApp nudge ${n}] {{funnel.offer_link}}`) : []),
          ),
        ],
      }),
    },
    {
      key: "onboarding",
      name: "W2 Buyer onboarding (20 emails over 3 weeks)",
      build: (ctx) => ({
        trigger: { type: "order_paid", productId: ctx.settings.offerProductId || null },
        steps: [
          tag("w2-tag", TAG.buyer),
          ...move(ctx, "w2-deal", "buyer"),
          email("w2-welcome", "Welcome! Your login inside", `${hi}\n\nWelcome to [course name]. Log in here: [course login link]\n\nJoin the WhatsApp group: {{funnel.whatsapp_group_link}}`),
          ...whatsappQr(ctx.settings, "w2-welcome-wa", `${hi} welcome to [course name]! Your login is in your email. Group: {{funnel.whatsapp_group_link}}`),
          ...emailSeries(
            "w2-o",
            [24, 48, 72, 96, 120, 144, 168, 192, 216, 240, 264, 288, 312, 336, 360, 384, 432, 480, 504],
            (n) => `[Onboarding ${n + 1}] [Subject]`,
            (n) => `${hi}\n\n[Onboarding email ${n + 1}: a tip, a win, or the next module.]`,
          ),
        ],
      }),
    },
    {
      key: "unlock",
      name: "W3 Assessment unlock (3 days to book)",
      build: (ctx) => {
        const assessment = pageUrl(ctx, "assessment");
        return {
          // Starts when the student finishes every lesson in module 3 (pick the course in the trigger).
          trigger: { type: "module_completed", courseId: null, moduleNumber: 3 },
          exitOn: [{ type: "appointment_booked" }],
          steps: [
            tag("w3-tag", TAG.unlocked),
            ...move(ctx, "w3-deal", "unlocked", false),
            email("w3-d0", "Your personal assessment call is unlocked", `${hi}\n\nYou've unlocked a personal assessment call. Book it in the next 3 days: ${assessment}`),
            ...whatsappQr(ctx.settings, "w3-d0-wa", `${hi} your assessment call is unlocked! Book in the next 3 days: ${assessment}`),
            wait("w3-wait-d1", 1, "days"),
            email("w3-d1", "2 days left to book your call", `${hi}\n\n[Reminder.] ${assessment}`),
            wait("w3-wait-d2", 1, "days"),
            email("w3-d2", "Last day tomorrow", `${hi}\n\n[Reminder.] ${assessment}`),
            ...whatsappQr(ctx.settings, "w3-d2-wa", `${hi} your assessment call window closes tomorrow: ${assessment}`),
            wait("w3-wait-d3", 1, "days"),
            email("w3-d3", "Today is the last day to book", `${hi}\n\n[Final reminder.] ${assessment}`),
          ],
        };
      },
    },
    {
      key: "booked",
      name: "W4 Call booked: prep",
      build: (ctx) => ({
        trigger: { type: "appointment_booked", calendarId: ctx.settings.calendarId || null },
        steps: [...move(ctx, "w4-deal", "booked", false, { back: true }), notify("w4-notify", "Assessment call booked: {{contact.name}}", "{{contact.name}} booked an assessment call."), untilCall(ctx, "w4-wait-24h", 1, "days"), email("w4-prep", "Before our call tomorrow", `${hi}\n\n[Prep content.]`)],
      }),
    },
    {
      key: "no_show",
      name: "W5 No-show: rebook",
      build: (ctx) => ({
        trigger: { type: "appointment_no_show", calendarId: ctx.settings.calendarId || null },
        exitOn: [{ type: "appointment_booked" }],
        steps: [tag("w5-tag", TAG.noShow), ...move(ctx, "w5-deal", "no_show", false), wait("w5-wait-5m", 5, "minutes"), email("w5-5m", "We missed you", `${hi}\n\nPick a new time: ${pageUrl(ctx, "booking")}`), ...emailSeries("w5-r", [24, 72], (n) => `[Rebook ${n}]`, (n) => `${hi}\n\n[Rebook reminder ${n}.] ${pageUrl(ctx, "booking")}`)],
      }),
    },
    {
      key: "done",
      name: "W6 Call done: follow-up",
      build: (ctx) => ({
        trigger: { type: "appointment_completed", calendarId: ctx.settings.calendarId || null },
        steps: [tag("w6-tag", TAG.done), ...move(ctx, "w6-deal", "done", false), ...emailSeries("w6-f", [24, 72, 168], (n) => `[Follow-up ${n}] Next steps`, (n) => `${hi}\n\n[Follow-up ${n}: the next programme.]`)],
      }),
    },
  ],
  checklist: ({ settings: s }) => [
    { key: "checkout", label: `Create the ${s.price || "₹699"} course product in Payments and add its checkout link as the offer link`, detail: "The opt-in popup sends people there after saving their details.", done: s.offerLink !== "" },
    { key: "product", label: "Pick the course product in settings", detail: "So W2 and W3 start on that payment only." },
    { key: "access", label: "Add \"Give course access\" and \"Give community access\" to W2", detail: "Choose your course and community in the steps (they can't be guessed)." },
    { key: "assessment", label: "Write the assessment questions", detail: "Forms → Personal assessment. The questions and answers are placeholders." },
    { key: "calendar", label: "Pick the booking calendar in settings", done: s.calendarId !== "" },
    { key: "group", label: "Add the WhatsApp group link", done: s.whatsappGroupLink !== "" },
    { key: "unlock", label: "Pick your course in W3's trigger (module 3 completed)", detail: "W3 starts when a student finishes every lesson in module 3. Left on \"Any course\", module 3 of any course counts." },
    { key: "no_show_trigger", label: "After each assessment call, mark it Completed or No-show", detail: "Calendars → Appointments. That starts W6 (call done) or W5 (no-show) and tags the contact." },
    { key: "copy", label: "Replace the placeholder copy", detail: "Pages: [square brackets]. Messages: [EDIT]." },
    { key: "publish", label: "Publish the funnel" },
  ],
};
