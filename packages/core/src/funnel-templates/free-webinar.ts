import { POPUP_FORM_FIELDS } from "../form-schema";
import { nextEventStart, PLACEHOLDER, type FunnelSettings } from "../funnel-settings";
import type { ExitGoal, WorkflowStep } from "../workflow-schema";
import type { FunnelTemplate, TemplateContext } from "./types";

/**
 * Free webinar (the reference template). T = the webinar start.
 *
 * Pages: registration (both buttons open the popup) → thank-you (WhatsApp group, add to calendar)
 * → webinar room and replay → offer link.
 * W1 registered: tag, register for the webinar, deal "Registered", confirmation now; reminders
 *    at T-1 day, the morning of, T-3 h, T-1 h, T-15 min and T (each skipped if already past).
 * W2 attended, W3 missed, W4 offer clicked: follow-ups that stop once they book or pay.
 *
 * Message copy is placeholder text marked [EDIT]: publishing asks to confirm while any is left.
 */

const TAG = { registered: "fn-fw-registered", attended: "fn-fw-attended", noShow: "fn-fw-no-show", offer: "fn-fw-offer-clicked" } as const;
const STOP: ExitGoal[] = [{ type: "appointment_booked" }, { type: "order_paid" }];
const hi = "Hi {{contact.first_name | there}},";

/** Steps for the chosen WhatsApp channel: QR sends free text; the official API needs an approved template; "none" sends nothing. */
function whatsapp(s: FunnelSettings, id: string, text: string, template?: { name: string; params: string[] }): WorkflowStep[] {
  if (s.whatsappChannel === "none") return [];
  if (s.whatsappChannel === "qr") return [{ id, type: "send_whatsapp", channel: "qr", body: `${PLACEHOLDER} ${text}`, template: "", language: "en", params: [], header: "", urlButtons: [] }];
  if (!template) return []; // Free text over the official API only works within 24 h of their last message.
  return [{ id, type: "send_whatsapp", channel: "api", body: "", template: template.name, language: "en", params: template.params, header: "", urlButtons: [] }];
}

const email = (id: string, subject: string, body: string): WorkflowStep => ({ id, type: "send_email", subject, body: `${PLACEHOLDER} ${body}` });

/** Waits relative to the event: the contact's own session (our room) or the funnel's event time (Zoom / Meet). */
function untilEvent(ctx: TemplateContext, id: string, amount: number, unit: "minutes" | "hours" | "days"): WorkflowStep {
  const own = ctx.settings.room === "in_app" && ctx.ids.webinarId;
  return { id, type: "wait_event", amount, unit, when: "before", source: own ? "webinar" : "funnel", ref: own ? ctx.ids.webinarId! : "", ifPassed: "skip_messages", time: "09:00", timezone: ctx.settings.timezone };
}

function move(ctx: TemplateContext, id: string, stage: string): WorkflowStep[] {
  const stageId = ctx.ids.stages[stage];
  if (!ctx.ids.pipelineId || !stageId) return [];
  return [{ id, type: "move_opportunity", pipelineId: ctx.ids.pipelineId, stageId, createIfMissing: true, title: "{{contact.name}}: {{funnel.event_title}}" }];
}

/** In our own room attendance is tracked; with Zoom or Meet the team adds the tag by hand (or by import). */
function webinarTrigger(ctx: TemplateContext, type: "webinar_attended" | "webinar_missed" | "webinar_offer_clicked", tag: string) {
  return ctx.settings.room === "in_app" && ctx.ids.webinarId ? ({ type, webinarId: ctx.ids.webinarId } as const) : ({ type: "tag_added", tag } as const);
}

export const freeWebinar: FunnelTemplate = {
  type: "free_webinar",
  ready: true,
  webinar: true,
  defaults: (now) => ({ eventStart: nextEventStart("Asia/Kolkata", 6, "19:00", 3, now), timezone: "Asia/Kolkata", durationMinutes: 60, room: "in_app", whatsappChannel: "qr" }),
  tags: Object.values(TAG),
  pipeline: {
    stages: [
      { key: "registered", name: "Registered" },
      { key: "attended", name: "Attended" },
      { key: "no_show", name: "No-show" },
      { key: "offer_clicked", name: "Offer clicked" },
      { key: "booked", name: "Booked" },
      { key: "won", name: "Won" },
      { key: "lost", name: "Lost" },
    ],
  },
  forms: [
    {
      key: "registration",
      name: "Webinar registration",
      fields: POPUP_FORM_FIELDS,
      submitLabel: "Reserve my free seat",
      successMessage: "You're registered! Check your email and WhatsApp for the details.",
      tags: [TAG.registered],
      redirectStep: "thank_you",
    },
  ],
  steps: [
    {
      key: "registration",
      name: "Registration page",
      kind: "page",
      slugSuffix: "",
      page: () => ({
        title: "Registration",
        popupForm: "registration",
        popup: { heading: "Reserve your free seat", subheading: "{{funnel.event_start}}. We'll send the joining link on WhatsApp and email." },
        sections: [
          {
            type: "hero",
            eyebrow: "Free live webinar · {{funnel.event_start}}",
            heading: "[Your big promise: the result people get from this webinar]",
            subheading: "[Who it's for, and what they'll be able to do after 60 minutes with {{funnel.host_name | us}}.]",
            ctaLabel: "Reserve my free seat",
            ctaHref: "#popup",
            secondaryCtaLabel: null,
            secondaryCtaHref: null,
            imageUrl: null,
            align: "center",
          },
          { type: "countdown", heading: "Starts in", endsAt: "{{funnel.event_start_iso}}", expiredText: "We're live now. Register to get the replay.", ctaLabel: null, ctaHref: "#popup" },
          {
            type: "features",
            heading: "What you'll learn",
            subheading: null,
            items: [
              { icon: "check", title: "[Lesson 1]", description: "[One sentence on the first thing they'll learn.]" },
              { icon: "zap", title: "[Lesson 2]", description: "[One sentence on the second thing.]" },
              { icon: "trophy", title: "[Lesson 3]", description: "[One sentence on the third thing.]" },
            ],
          },
          { type: "text", heading: "Your host: {{funnel.host_name | [Host name]}}", body: "[A short host bio: who they are, who they've helped, and why they're the right person to teach this.]" },
          { type: "testimonials", heading: "What people say", items: [{ quote: "[A real testimonial from a past attendee or client.]", name: "[Client name]", role: null }] },
          {
            type: "faq",
            heading: "Questions",
            items: [
              { question: "Is it really free?", answer: "Yes. The webinar is free to attend." },
              { question: "Will there be a replay?", answer: "[Yes, for a limited time, for everyone who registers.]" },
              { question: "How do I join?", answer: "After you register, we send your joining link by email and WhatsApp, and remind you before we start." },
            ],
          },
          { type: "cta", heading: "Save your seat for {{funnel.event_date}}", subheading: "Free. 60 minutes. Live with {{funnel.host_name | the host}}.", ctaLabel: "Reserve my free seat", ctaHref: "#popup" },
        ],
      }),
    },
    {
      key: "thank_you",
      name: "Thank-you page",
      kind: "page",
      slugSuffix: "thank-you",
      page: () => ({
        title: "Thank you",
        sections: [
          {
            type: "hero",
            eyebrow: "You're in",
            heading: "You're registered! One last step.",
            subheading: "The webinar is on {{funnel.event_start}}. Join the WhatsApp group so you don't miss the joining link and reminders.",
            ctaLabel: "Join the WhatsApp group",
            ctaHref: "{{custom_values.whatsapp_group_link}}",
            secondaryCtaLabel: "Add to calendar",
            secondaryCtaHref: "{{funnel.calendar_link}}",
            imageUrl: null,
            align: "center",
          },
          { type: "countdown", heading: "Starts in", endsAt: "{{funnel.event_start_iso}}", expiredText: "We're live! Check your email or WhatsApp for your link.", ctaLabel: null, ctaHref: "" },
          { type: "text", heading: "What happens next", body: "1. Check your email and WhatsApp: your joining link is there.\n\n2. Add the webinar to your calendar.\n\n3. [Anything to prepare: a notebook, a question you want answered.]" },
        ],
      }),
    },
    { key: "room", name: "Webinar room and replay", kind: "webinar", url: "{{funnel.join_link}}" },
    { key: "offer", name: "Offer", kind: "link", url: "{{funnel.offer_link}}" },
  ],
  workflows: [
    {
      key: "registered",
      name: "W1 Registered: confirmation and reminders",
      build: (ctx) => {
        const s = ctx.settings;
        const own = s.room === "in_app" && ctx.ids.webinarId;
        const join = "Your joining link: {{funnel.join_link}}";
        return {
          trigger: { type: "form_submitted", formId: ctx.ids.forms.registration ?? null },
          steps: [
            { id: "w1-tag", type: "add_tag", tag: TAG.registered },
            ...(own ? [{ id: "w1-register", type: "register_webinar", webinarId: ctx.ids.webinarId! } as WorkflowStep] : []),
            ...move(ctx, "w1-deal", "registered"),
            email("w1-confirm", "You're registered: {{funnel.event_title}}", `${hi}\n\nYour registration is successful. See you on {{funnel.event_start}}.\n\nJoin the WhatsApp group for updates: {{funnel.whatsapp_group_link}}\n\n${join}`),
            ...whatsapp(s, "w1-confirm-wa", `${hi} you're registered for {{funnel.event_title}} on {{funnel.event_start}}. Join the WhatsApp group: {{funnel.whatsapp_group_link}}`, {
              name: "webinar_registered",
              params: ["{{contact.first_name | there}}", "{{funnel.event_title}}", "{{funnel.event_start}}", "{{funnel.whatsapp_group_link}}"],
            }),
            untilEvent(ctx, "w1-wait-1d", 1, "days"),
            email("w1-24h", "Tomorrow: {{funnel.event_title}}", `${hi}\n\nA reminder that {{funnel.event_title}} is tomorrow, {{funnel.event_start}}.\n\n${join}`),
            ...whatsapp(s, "w1-24h-wa", `${hi} {{funnel.event_title}} is tomorrow at {{funnel.event_time}}. See you there!`, {
              name: "webinar_reminder_24h",
              params: ["{{contact.first_name | there}}", "{{funnel.event_title}}", "{{funnel.event_time}}"],
            }),
            { ...untilEvent(ctx, "w1-wait-morning", 0, "hours"), when: "day_of", time: "09:00" },
            email("w1-morning", "Today: {{funnel.event_title}}", `${hi}\n\nIt's today! {{funnel.event_title}} starts at {{funnel.event_time}}.\n\n${join}`),
            ...whatsapp(s, "w1-morning-wa", `${hi} it's today! {{funnel.event_title}} starts at {{funnel.event_time}}.`, {
              name: "webinar_reminder_1h",
              params: ["{{contact.first_name | there}}", "{{funnel.event_title}}", "today at {{funnel.event_time}}", "{{funnel.join_link}}"],
            }),
            untilEvent(ctx, "w1-wait-3h", 3, "hours"),
            ...whatsapp(s, "w1-3h-wa", `${hi} {{funnel.event_title}} starts in 3 hours. Keep this link handy: {{funnel.join_link}}`, {
              name: "webinar_reminder_1h",
              params: ["{{contact.first_name | there}}", "{{funnel.event_title}}", "in 3 hours", "{{funnel.join_link}}"],
            }),
            untilEvent(ctx, "w1-wait-1h", 1, "hours"),
            email("w1-1h", "Starting in 1 hour: {{funnel.event_title}}", `${hi}\n\nWe start in about an hour.\n\n${join}`),
            ...whatsapp(s, "w1-1h-wa", `${hi} we start in 1 hour. Join here: {{funnel.join_link}}`, {
              name: "webinar_reminder_1h",
              params: ["{{contact.first_name | there}}", "{{funnel.event_title}}", "in 1 hour", "{{funnel.join_link}}"],
            }),
            untilEvent(ctx, "w1-wait-15m", 15, "minutes"),
            ...whatsapp(s, "w1-15m-wa", `${hi} we start in 15 minutes. Join here: {{funnel.join_link}}`, {
              name: "webinar_reminder_1h",
              params: ["{{contact.first_name | there}}", "{{funnel.event_title}}", "in 15 minutes", "{{funnel.join_link}}"],
            }),
            email("w1-15m", "Starting in 15 minutes", `${hi}\n\nWe start in 15 minutes. Grab a notebook and join a few minutes early.\n\n${join}`),
            untilEvent(ctx, "w1-wait-live", 0, "minutes"),
            ...whatsapp(s, "w1-live-wa", `${hi} we're live now! Join here: {{funnel.join_link}}`, { name: "webinar_live_now", params: ["{{contact.first_name | there}}", "{{funnel.join_link}}"] }),
            email("w1-live", "We're live: {{funnel.event_title}}", `${hi}\n\nWe're starting now!\n\n${join}`),
          ],
        };
      },
    },
    {
      key: "attended",
      name: "W2 Attended: replay, offer and follow-ups",
      build: (ctx) => ({
        trigger: webinarTrigger(ctx, "webinar_attended", TAG.attended),
        exitOn: STOP,
        steps: [
          { id: "w2-tag", type: "add_tag", tag: TAG.attended },
          ...move(ctx, "w2-deal", "attended"),
          { id: "w2-wait-2h", type: "wait", amount: 2, unit: "hours" },
          email("w2-replay", "Thanks for joining! The replay and the offer", `${hi}\n\nThank you for coming to {{funnel.event_title}}. Here's the replay: {{funnel.replay_link}}\n\nAnd here's the offer we talked about: {{funnel.offer_link}}`),
          ...whatsapp(ctx.settings, "w2-replay-wa", `${hi} thanks for joining! Replay: {{funnel.replay_link}} and the offer: {{funnel.offer_link}}`, {
            name: "webinar_replay",
            params: ["{{contact.first_name | there}}", "{{funnel.replay_link}}"],
          }),
          { id: "w2-wait-1d", type: "wait", amount: 1, unit: "days" },
          email("w2-objection", "Is this right for you?", `${hi}\n\n[Answer the biggest question or doubt people have about the offer.]\n\n{{funnel.offer_link}}`),
          { id: "w2-wait-2d", type: "wait", amount: 1, unit: "days" },
          email("w2-proof", "What happened for [a client]", `${hi}\n\n[A short real story or result from someone who took the offer.]\n\n{{funnel.offer_link}}`),
          { id: "w2-wait-3d", type: "wait", amount: 1, unit: "days" },
          email("w2-close", "Last reminder", `${hi}\n\n[A short closing reminder: what they get and when the offer ends.]\n\n{{funnel.offer_link}}`),
        ],
      }),
    },
    {
      key: "missed",
      name: "W3 Missed: replay and follow-ups",
      build: (ctx) => ({
        trigger: webinarTrigger(ctx, "webinar_missed", TAG.noShow),
        exitOn: STOP,
        steps: [
          { id: "w3-tag", type: "add_tag", tag: TAG.noShow },
          ...move(ctx, "w3-deal", "no_show"),
          { id: "w3-wait-1h", type: "wait", amount: 1, unit: "hours" },
          email("w3-replay", "Sorry we missed you: here's the replay", `${hi}\n\nWe missed you at {{funnel.event_title}}. The good news: the replay is up for a limited time.\n\n{{funnel.replay_link}}`),
          ...whatsapp(ctx.settings, "w3-replay-wa", `${hi} we missed you! Watch the replay here: {{funnel.replay_link}}`, {
            name: "webinar_replay",
            params: ["{{contact.first_name | there}}", "{{funnel.replay_link}}"],
          }),
          { id: "w3-wait-1d", type: "wait", amount: 1, unit: "days" },
          email("w3-expiry", "The replay comes down soon", `${hi}\n\n[When the replay comes down.] Watch it while you can: {{funnel.replay_link}}`),
          { id: "w3-wait-3d", type: "wait", amount: 2, unit: "days" },
          email("w3-offer", "In case it helps", `${hi}\n\n[A softer version of the offer, for people who didn't watch.]\n\n{{funnel.offer_link}}`),
        ],
      }),
    },
    {
      key: "offer_clicked",
      name: "W4 Offer clicked: nudge",
      build: (ctx) => ({
        trigger: webinarTrigger(ctx, "webinar_offer_clicked", TAG.offer),
        exitOn: STOP,
        steps: [
          { id: "w4-tag", type: "add_tag", tag: TAG.offer },
          ...move(ctx, "w4-deal", "offer_clicked"),
          { id: "w4-notify", type: "notify_team", to: "admins", emails: "", subject: "Offer clicked: {{contact.name}}", body: "{{contact.name}} ({{contact.phone}}, {{contact.email}}) clicked the offer in {{funnel.event_title}}." },
          { id: "w4-wait-30m", type: "wait", amount: 30, unit: "minutes" },
          // Official API: free text only within 24 h of their last message, so this one is QR only.
          ...(ctx.settings.whatsappChannel === "qr" ? whatsapp(ctx.settings, "w4-wa", `${hi} saw you checked out the offer. Any questions? Just reply here.`) : []),
          { id: "w4-wait-1d", type: "wait", amount: 1, unit: "days" },
          email("w4-faq", "Your questions, answered", `${hi}\n\n[Answer the 3 to 5 most common questions about the offer.]\n\n{{funnel.offer_link}}`),
        ],
      }),
    },
  ],
  checklist: ({ settings: s, webinarId }) => {
    const future = s.eventStart !== "" && Date.parse(s.eventStart) > Date.now();
    return [
      { key: "event", label: "Set the webinar date and time", detail: "Funnel settings. Reminders count back from this time.", done: future },
      { key: "host", label: "Add the host's name", done: s.hostName !== "" },
      { key: "group", label: "Add the WhatsApp group link", detail: "Shown on the thank-you page and in the confirmation.", done: s.whatsappGroupLink !== "" },
      s.room === "in_app"
        ? { key: "room", label: "Set up the webinar room", detail: webinarId ? "Open the linked webinar and connect YouTube Live (or add the video)." : "No webinar is linked." }
        : { key: "room", label: `Add the ${s.room === "zoom" ? "Zoom" : "Google Meet"} link`, detail: "Attendance isn't tracked for outside rooms: add the tags fn-fw-attended / fn-fw-no-show to run the follow-ups.", done: s.joinLink !== "" },
      { key: "offer", label: "Add the offer link", detail: "Used in the follow-ups and the room's offer button.", done: s.offerLink !== "" },
      { key: "email", label: "Connect email sending", detail: "Settings → Email (or the built-in sender). Without it, emails are skipped." },
      s.whatsappChannel === "qr"
        ? { key: "whatsapp", label: "Link WhatsApp (QR)", detail: "Conversations → WhatsApp. Without it, WhatsApp steps are skipped (not failed)." }
        : s.whatsappChannel === "api"
          ? { key: "whatsapp", label: "Get the 5 WhatsApp templates approved", detail: "WhatsApp → Templates: webinar_registered, webinar_reminder_24h, webinar_reminder_1h, webinar_live_now, webinar_replay (texts below)." }
          : { key: "whatsapp", label: "WhatsApp is off for this funnel", detail: "Reminders go by email only.", done: true },
      { key: "copy", label: "Replace the placeholder copy", detail: "Pages: text in [square brackets]. Messages: text marked [EDIT]." },
      { key: "publish", label: "Publish the funnel", detail: "Publishes the pages, turns on the form and the 4 automations, and opens the webinar." },
    ];
  },
  whatsappTemplates: [
    { name: "webinar_registered", category: "UTILITY", body: "Hi {{1}}, you're registered for {{2}} on {{3}}. Join the WhatsApp group for updates: {{4}}", example: ["Asha", "Grow your clinic", "Saturday, 14 March, 7:00 pm IST", "https://chat.whatsapp.com/abc"] },
    { name: "webinar_reminder_24h", category: "UTILITY", body: "Hi {{1}}, a reminder that {{2}} is tomorrow at {{3}}. See you there!", example: ["Asha", "Grow your clinic", "7:00 pm IST"] },
    { name: "webinar_reminder_1h", category: "UTILITY", body: "Hi {{1}}, {{2}} starts {{3}}. Join here: {{4}}", example: ["Asha", "Grow your clinic", "in 1 hour", "https://crm.asrmediapro.com/w/room/abc"] },
    { name: "webinar_live_now", category: "UTILITY", body: "Hi {{1}}, we're live now! Join here: {{2}}", example: ["Asha", "https://crm.asrmediapro.com/w/room/abc"] },
    { name: "webinar_replay", category: "MARKETING", body: "Hi {{1}}, here's the replay of the webinar, up for a limited time: {{2}}", example: ["Asha", "https://crm.asrmediapro.com/w/room/abc"] },
  ],
};
