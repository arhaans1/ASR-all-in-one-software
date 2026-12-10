import { POPUP_FORM_FIELDS } from "../form-schema";
import { nextEventStart } from "../funnel-settings";
import type { WorkflowStep } from "../workflow-schema";
import { email, hi, move, stageWorkflow, STOP_BOOKED_PAID, STOP_PAID, tag, wait, webinarReminders, webinarTrigger, WEBINAR_WA_TEMPLATES, whatsapp } from "./helpers";
import type { FunnelTemplate } from "./types";

/**
 * Paid webinar. The popup saves the lead BEFORE payment, then sends them to the checkout
 * (the offer link). Ticket ₹19, order bump ₹199, VIP upgrade ₹999 by default, all editable.
 * The order bump and coupons are set on the ticket product in Payments (docs/PAYMENTS.md).
 */

const TAG = { lead: "fn-pw-lead", paid: "fn-pw-paid", attended: "fn-pw-attended", noShow: "fn-pw-no-show" } as const;

export const paidWebinar: FunnelTemplate = {
  type: "paid_webinar",
  ready: true,
  webinar: true,
  defaults: (now) => ({
    eventStart: nextEventStart("Asia/Kolkata", 6, "19:00", 5, now),
    timezone: "Asia/Kolkata",
    durationMinutes: 90,
    room: "in_app",
    whatsappChannel: "qr",
    price: "₹19",
    orderBumpPrice: "₹199",
    upsellPrice: "₹999",
  }),
  tags: Object.values(TAG),
  pipeline: {
    stages: [
      { key: "lead", name: "Lead (not paid)" },
      { key: "paid", name: "Paid" },
      { key: "attended", name: "Attended" },
      { key: "no_show", name: "No-show" },
      { key: "vip", name: "VIP upgrade" },
      { key: "booked", name: "Call booked" },
      { key: "won", name: "Won" },
      { key: "lost", name: "Lost" },
    ],
  },
  forms: [
    {
      key: "checkout_lead",
      name: "Webinar ticket",
      fields: POPUP_FORM_FIELDS,
      submitLabel: "Continue to payment",
      successMessage: "Thanks! Taking you to the payment page…",
      tags: [TAG.lead],
      redirectSetting: "offerLink",
      redirectStep: "thank_you",
    },
  ],
  steps: [
    {
      key: "sales",
      name: "Sales page",
      kind: "page",
      slugSuffix: "",
      page: () => ({
        title: "Sales page",
        popupForm: "checkout_lead",
        popup: { heading: "Get your seat for {{funnel.price | ₹19}}", subheading: "{{funnel.event_start}}. Enter your details, then pay on the next page." },
        sections: [
          {
            type: "hero",
            eyebrow: "Live workshop · {{funnel.event_start}}",
            heading: "[Your big promise for this paid workshop]",
            subheading: "[Who it's for and what they'll walk away with.] Just {{funnel.price | ₹19}}.",
            ctaLabel: "Get my seat for {{funnel.price | ₹19}}",
            ctaHref: "#popup",
            secondaryCtaLabel: null,
            secondaryCtaHref: null,
            imageUrl: null,
            align: "center",
          },
          { type: "countdown", heading: "Starts in", endsAt: "{{funnel.event_start_iso}}", expiredText: "Registration is closed.", ctaLabel: null, ctaHref: "#popup" },
          {
            type: "features",
            heading: "What you'll get",
            subheading: null,
            items: [
              { icon: "check", title: "[Outcome 1]", description: "[One sentence.]" },
              { icon: "zap", title: "[Outcome 2]", description: "[One sentence.]" },
              { icon: "trophy", title: "[Outcome 3]", description: "[One sentence.]" },
            ],
          },
          { type: "text", heading: "Your host: {{funnel.host_name | [Host name]}}", body: "[A short host bio.]" },
          { type: "testimonials", heading: "What people say", items: [{ quote: "[A real testimonial.]", name: "[Client name]", role: null }] },
          {
            type: "pricing",
            heading: "Your seat",
            subheading: null,
            plans: [{ name: "Workshop seat", price: "{{funnel.price | ₹19}}", period: null, features: ["Live workshop", "[Bonus 1]", "[Bonus 2]"], ctaLabel: "Get my seat", ctaHref: "#popup", highlighted: true }],
          },
          { type: "faq", heading: "Questions", items: [{ question: "Why is it only {{funnel.price | ₹19}}?", answer: "[Your reason.]" }, { question: "Will there be a recording?", answer: "[Answer.]" }] },
        ],
      }),
    },
    { key: "checkout", name: "Checkout", kind: "checkout", url: "{{funnel.offer_link}}" },
    {
      key: "thank_you",
      name: "Thank-you page (VIP upgrade)",
      kind: "page",
      slugSuffix: "thank-you",
      page: () => ({
        title: "Thank you",
        sections: [
          {
            type: "hero",
            eyebrow: "Seat confirmed",
            heading: "You're in! Join the WhatsApp group next.",
            subheading: "The workshop is on {{funnel.event_start}}.",
            ctaLabel: "Join the WhatsApp group",
            ctaHref: "{{custom_values.whatsapp_group_link}}",
            secondaryCtaLabel: "Add to calendar",
            secondaryCtaHref: "{{funnel.calendar_link}}",
            imageUrl: null,
            align: "center",
          },
          {
            type: "cta",
            heading: "One-time offer: upgrade to VIP for {{funnel.upsell_price | ₹999}}",
            subheading: "[What VIP adds: e.g. the recording, a workbook and a Q&A call.] Only on this page.",
            ctaLabel: "Upgrade to VIP",
            ctaHref: "{{funnel.upsell_link}}",
          },
        ],
      }),
    },
    { key: "room", name: "Webinar room and replay", kind: "webinar", url: "{{funnel.join_link}}" },
  ],
  workflows: [
    {
      key: "abandoned",
      name: "W1 Payment not finished: reminders",
      build: (ctx) => ({
        trigger: { type: "form_submitted", formId: ctx.ids.forms.checkout_lead ?? null },
        exitOn: STOP_PAID,
        steps: [
          tag("w1-tag", TAG.lead),
          ...move(ctx, "w1-deal", "lead"),
          wait("w1-wait-15m", 15, "minutes"),
          email("w1-15m", "Your seat isn't confirmed yet", `${hi}\n\nYou started registering for {{funnel.event_title}} but the payment didn't go through. Finish here: {{funnel.offer_link}}`),
          ...whatsapp(ctx.settings, "w1-15m-wa", `${hi} your seat for {{funnel.event_title}} isn't confirmed yet. Finish here: {{funnel.offer_link}}`),
          wait("w1-wait-2h", 105, "minutes"),
          email("w1-2h", "Still want your seat?", `${hi}\n\n[A short reminder of what they'll get.] {{funnel.offer_link}}`),
          wait("w1-wait-24h", 22, "hours"),
          email("w1-24h", "Seats are filling up", `${hi}\n\n[Reminder with a testimonial.] {{funnel.offer_link}}`),
          ...whatsapp(ctx.settings, "w1-24h-wa", `${hi} a reminder: {{funnel.event_title}} is on {{funnel.event_start}}. Get your seat: {{funnel.offer_link}}`),
          wait("w1-wait-3d", 2, "days"),
          email("w1-3d", "Last chance", `${hi}\n\n[Final reminder.] {{funnel.offer_link}}`),
        ],
      }),
    },
    {
      key: "paid",
      name: "W2 Paid: confirmation and reminders",
      build: (ctx) => {
        const own = ctx.ids.webinarId;
        return {
          trigger: { type: "order_paid", productId: ctx.settings.offerProductId || null },
          steps: [
            tag("w2-tag", TAG.paid),
            ...(own ? [{ id: "w2-register", type: "register_webinar", webinarId: ctx.ids.webinarId! } as WorkflowStep] : []),
            ...move(ctx, "w2-deal", "paid"),
            email("w2-confirm", "Seat confirmed: {{funnel.event_title}}", `${hi}\n\nYour seat is confirmed for {{funnel.event_start}}.\n\nJoin the WhatsApp group: {{funnel.whatsapp_group_link}}\n\nYour joining link: {{funnel.join_link}}`),
            ...whatsapp(ctx.settings, "w2-confirm-wa", `${hi} your seat for {{funnel.event_title}} on {{funnel.event_start}} is confirmed. Join the group: {{funnel.whatsapp_group_link}}`, {
              name: "webinar_registered",
              params: ["{{contact.first_name | there}}", "{{funnel.event_title}}", "{{funnel.event_start}}", "{{funnel.whatsapp_group_link}}"],
            }),
            ...webinarReminders(ctx, "w2"),
          ],
        };
      },
    },
    {
      key: "attended",
      name: "W3 Attended: follow-ups",
      build: (ctx) => ({
        trigger: webinarTrigger(ctx, "webinar_attended", TAG.attended),
        exitOn: STOP_BOOKED_PAID,
        steps: [
          tag("w3-tag", TAG.attended),
          ...move(ctx, "w3-deal", "attended", true, { back: true }),
          wait("w3-wait-2h", 2, "hours"),
          email("w3-replay", "Thanks for coming! The replay and next step", `${hi}\n\nReplay: {{funnel.replay_link}}\n\n[Your next offer.] {{funnel.offer_link}}`),
          wait("w3-wait-1d", 1, "days"),
          email("w3-follow", "[Follow-up subject]", `${hi}\n\n[Follow-up.]`),
          wait("w3-wait-3d", 2, "days"),
          email("w3-close", "[Closing reminder subject]", `${hi}\n\n[Closing reminder.]`),
        ],
      }),
    },
    {
      key: "missed",
      name: "W4 Missed: replay straight away",
      build: (ctx) => ({
        trigger: webinarTrigger(ctx, "webinar_missed", TAG.noShow),
        exitOn: STOP_BOOKED_PAID,
        steps: [
          tag("w4-tag", TAG.noShow),
          ...move(ctx, "w4-deal", "no_show"),
          email("w4-replay", "Here's your replay", `${hi}\n\nYou paid for {{funnel.event_title}}, so here's the replay: {{funnel.replay_link}}`),
          ...whatsapp(ctx.settings, "w4-replay-wa", `${hi} here's your replay of {{funnel.event_title}}: {{funnel.replay_link}}`, { name: "webinar_replay", params: ["{{contact.first_name | there}}", "{{funnel.replay_link}}"] }),
          wait("w4-wait-1d", 1, "days"),
          email("w4-follow", "[Follow-up subject]", `${hi}\n\n[Follow-up.]`),
        ],
      }),
    },
    stageWorkflow("booked", "W5 Booked a call: deal to Call booked", "appointment_booked", "booked"),
  ],
  checklist: ({ settings: s }) => [
    { key: "event", label: "Set the workshop date and time", done: s.eventStart !== "" && Date.parse(s.eventStart) > Date.now() },
    { key: "checkout", label: `Create the ${s.price || "₹19"} product in Payments and add its checkout link as the offer link`, detail: "The popup sends people there after saving their details.", done: s.offerLink !== "" },
    { key: "product", label: "Pick the product in settings so W2 starts on that payment only", detail: "Otherwise any payment in this account starts W2." },
    { key: "group", label: "Add the WhatsApp group link", done: s.whatsappGroupLink !== "" },
    { key: "upsell", label: `Add the ${s.upsellPrice || "₹999"} VIP upgrade link (thank-you page)`, done: s.upsellLink !== "" },
    { key: "order_bump", label: `Add the ${s.orderBumpPrice || "₹199"} order bump (recording and workbook) to the checkout`, detail: "Payments: create the bump product (same currency and provider), then Order bump on the ticket product." },
    { key: "coupon", label: "Optional: make coupon codes for the checkout", detail: "Payments → Coupons. Share the checkout link with ?coupon=CODE to fill it in." },
    { key: "room", label: s.room === "in_app" ? "Set up the webinar room (YouTube Live or a video)" : "Add the Zoom or Meet link", done: s.room === "in_app" ? undefined : s.joinLink !== "" },
    { key: "copy", label: "Replace the placeholder copy", detail: "Pages: [square brackets]. Messages: [EDIT]." },
    { key: "publish", label: "Publish the funnel" },
  ],
  whatsappTemplates: WEBINAR_WA_TEMPLATES,
};
