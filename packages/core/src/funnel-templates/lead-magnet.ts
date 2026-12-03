import { POPUP_FORM_FIELDS } from "../form-schema";
import { email, emailSeries, hi, move, notify, stageWorkflow, STOP_BOOKED_PAID, tag, whatsapp, whatsappQr } from "./helpers";
import type { FunnelTemplate } from "./types";

/**
 * Lead magnet: opt-in page with a popup → delivery page (the guide or video, then a next
 * step). A 7-day nurture with WhatsApp on days 0, 2 and 5 that stops once they book or pay.
 * Booking a call moves the deal to "Booked"; paying (the tripwire or offer) moves it to "Won".
 */

const TAG = { optin: "fn-lm-optin", complete: "fn-lm-nurture-complete" } as const;

export const leadMagnet: FunnelTemplate = {
  type: "lead_magnet",
  ready: true,
  defaults: () => ({ timezone: "Asia/Kolkata", whatsappChannel: "qr" }),
  tags: Object.values(TAG),
  pipeline: {
    stages: [
      { key: "optin", name: "Opted in" },
      { key: "engaged", name: "Engaged" },
      { key: "booked", name: "Call booked" },
      { key: "won", name: "Won" },
      { key: "lost", name: "Lost" },
    ],
  },
  forms: [{ key: "optin", name: "Lead magnet opt-in", fields: POPUP_FORM_FIELDS, submitLabel: "Send it to me", successMessage: "Sent! Check your email and WhatsApp.", tags: [TAG.optin], redirectStep: "delivery" }],
  steps: [
    {
      key: "optin",
      name: "Opt-in page",
      kind: "page",
      slugSuffix: "",
      page: () => ({
        title: "Opt-in",
        popupForm: "optin",
        popup: { heading: "Get the free [guide]", subheading: "We'll send it by email and WhatsApp." },
        sections: [
          { type: "hero", eyebrow: "Free [guide / video / checklist]", heading: "[The result the free resource gives]", subheading: "[Who it's for.]", ctaLabel: "Get it free", ctaHref: "#popup", secondaryCtaLabel: null, secondaryCtaHref: null, imageUrl: null, align: "left" },
          { type: "features", heading: "Inside you'll find", subheading: null, items: [{ icon: "check", title: "[Bullet 1]", description: "[One sentence.]" }, { icon: "check", title: "[Bullet 2]", description: "[One sentence.]" }, { icon: "check", title: "[Bullet 3]", description: "[One sentence.]" }] },
          { type: "cta", heading: "[Get it now]", subheading: null, ctaLabel: "Send it to me", ctaHref: "#popup" },
        ],
      }),
    },
    {
      key: "delivery",
      name: "Delivery page",
      kind: "page",
      slugSuffix: "thank-you",
      page: () => ({
        title: "Delivery",
        sections: [
          { type: "hero", eyebrow: "It's yours", heading: "Here's your free [guide]", subheading: "We've also sent it to your email and WhatsApp.", ctaLabel: "Open it now", ctaHref: "{{funnel.resource_link}}", secondaryCtaLabel: null, secondaryCtaHref: null, imageUrl: null, align: "center" },
          { type: "cta", heading: "[Next step: e.g. book a free call or get the starter offer]", subheading: null, ctaLabel: "[Next step]", ctaHref: "{{funnel.offer_link}}" },
        ],
      }),
    },
  ],
  workflows: [
    {
      key: "nurture",
      name: "W1 Delivery and 7-day nurture",
      build: (ctx) => ({
        trigger: { type: "form_submitted", formId: ctx.ids.forms.optin ?? null },
        exitOn: STOP_BOOKED_PAID,
        steps: [
          tag("w1-tag", TAG.optin),
          ...move(ctx, "w1-deal", "optin"),
          email("w1-now", "Here's your free [guide]", `${hi}\n\nHere it is: {{funnel.resource_link}}\n\n[One line on how to use it.]`),
          ...whatsapp(ctx.settings, "w1-now-wa", `${hi} here's your free [guide]: {{funnel.resource_link}}`),
          ...emailSeries(
            "w1-n",
            [24, 48, 72, 96, 120, 168],
            (n) => `[Nurture ${n}] [Subject]`,
            (n) => `${hi}\n\n[Nurture email ${n}.]${n >= 4 ? "\n\n[Next step] {{funnel.offer_link}}" : ""}`,
            (n) => (n === 2 || n === 5 ? whatsappQr(ctx.settings, `w1-wa${n}`, `${hi} [WhatsApp nudge on day ${n}]`) : []),
          ),
          tag("w1-done", TAG.complete),
        ],
      }),
    },
    {
      key: "engaged",
      name: "W2 Clicked the next step: engaged",
      build: (ctx) => ({
        trigger: { type: "trigger_link_clicked", linkId: null },
        steps: [...move(ctx, "w2-deal", "engaged", false), notify("w2-notify", "Engaged lead: {{contact.name}}", "{{contact.name}} ({{contact.phone}}) clicked the next step.")],
      }),
    },
    stageWorkflow("booked", "W3 Booked a call: deal to Call booked", "appointment_booked", "booked"),
    stageWorkflow("won", "W4 Paid: deal to Won", "order_paid", "won"),
  ],
  checklist: ({ settings: s }) => [
    { key: "resource", label: "Add the guide or video link", detail: "Shown on the delivery page and in the first messages.", done: s.resourceLink !== "" },
    { key: "offer", label: "Add the next-step link (booking or starter offer)", done: s.offerLink !== "" },
    { key: "image", label: "Add a mock-up image of the guide to the opt-in page" },
    { key: "trigger_link", label: "Create a trigger link for the next step and pick it in W2", detail: "Otherwise W2 runs on any trigger link click." },
    { key: "tripwire", label: "Optional: a low-priced tripwire offer as the next step", detail: "Create the product in Payments (an order bump and coupons are optional) and use its checkout link as the next-step link." },
    { key: "copy", label: "Replace the placeholder copy", detail: "Pages: [square brackets]. Messages: [EDIT]." },
    { key: "publish", label: "Publish the funnel" },
  ],
};
