import { newField, type FormField } from "../form-schema";
import type { WorkflowStep } from "../workflow-schema";
import { hi, move, notify, stageWorkflow, tag } from "./helpers";
import type { FunnelTemplate } from "./types";

/**
 * Lead generation (docs/FUNNELS.md "Lead generation"): an opt-in page with the form on the page (name, email, phone)
 * → a thank-you / download page with the lead magnet (a link or a file from the Library). The "Lead form submitted"
 * automation tags the contact, puts them in the funnel's pipeline at "New lead", emails the lead magnet (optional:
 * the sendResourceEmail setting) and tells the team. With a Meta pixel (dataset) on the funnel, the form sends Meta's
 * Lead event automatically (Tracking tab). Unlike "Lead magnet" there's no WhatsApp and no nurture series.
 */

const TAG = "fn-lg-lead";

export const LEAD_GEN_FIELDS: FormField[] = [
  { ...newField("first_name", "name"), label: "Name", placeholder: "Your name", required: true },
  { ...newField("email", "email"), placeholder: "you@example.com", required: true },
  { ...newField("phone", "phone"), label: "Phone", required: true },
  { ...newField("consent", "consent"), label: "I agree to receive emails about this and similar offers.", required: true },
];

/** The delivery email: ready to send as it is (no [EDIT] placeholders), so a lead-gen funnel can go live straight away. */
const deliveryEmail: WorkflowStep = {
  id: "lg-email",
  type: "send_email",
  subject: "Here's your {{funnel.event_title}}",
  body: `${hi}\n\nThanks for signing up. Here it is:\n{{funnel.resource_link}}\n\nIf the link doesn't open, reply to this email and we'll send it again.`,
};

export const leadGen: FunnelTemplate = {
  type: "lead_gen",
  ready: true,
  defaults: () => ({ timezone: "Asia/Kolkata", whatsappChannel: "none", sendResourceEmail: true }),
  tags: [TAG],
  pipeline: {
    stages: [
      { key: "new", name: "New lead" },
      { key: "contacted", name: "Contacted" },
      { key: "qualified", name: "Qualified" },
      { key: "won", name: "Won" },
      { key: "lost", name: "Lost" },
    ],
  },
  forms: [{ key: "lead", name: "Lead form", fields: LEAD_GEN_FIELDS, submitLabel: "Get instant access", successMessage: "Done! Taking you to your download…", tags: [TAG], redirectStep: "thank_you" }],
  steps: [
    {
      key: "optin",
      name: "Opt-in page",
      kind: "page",
      slugSuffix: "",
      page: (ctx) => ({
        title: "Opt-in",
        sections: [
          { type: "hero", eyebrow: "Free [guide / checklist / video]", heading: "[The result your lead magnet gives, in one line]", subheading: "[Who it's for and why it helps. One or two sentences.]", ctaLabel: "Get it free", ctaHref: "#form", secondaryCtaLabel: null, secondaryCtaHref: null, imageUrl: null, align: "left" },
          { type: "features", heading: "What you'll get", subheading: null, items: [{ icon: "check", title: "[Point 1]", description: "[One sentence.]" }, { icon: "check", title: "[Point 2]", description: "[One sentence.]" }, { icon: "check", title: "[Point 3]", description: "[One sentence.]" }] },
          { type: "form", heading: "Get your free copy", subheading: "Enter your details and it's yours instantly.", formId: ctx.ids.forms.lead ?? null },
        ],
      }),
    },
    {
      key: "thank_you",
      name: "Thank-you / download page",
      kind: "page",
      slugSuffix: "thank-you",
      page: (ctx) => ({
        title: "Thank you",
        sections: [
          {
            type: "hero",
            eyebrow: "You're in",
            heading: "Here's your free [guide]",
            subheading: ctx.settings.sendResourceEmail ? "Download it below. We've also emailed you the link." : "Download it below.",
            ctaLabel: "Download now",
            ctaHref: "{{funnel.resource_link}}",
            secondaryCtaLabel: null,
            secondaryCtaHref: null,
            imageUrl: null,
            align: "center",
          },
          { type: "text", heading: "What's next", body: "[Tell them what to do next: e.g. book a free call, join the WhatsApp group, or watch the video.]" },
        ],
      }),
    },
  ],
  workflows: [
    {
      key: "lead",
      name: "Lead form submitted",
      build: (ctx) => ({
        trigger: { type: "form_submitted", formId: ctx.ids.forms.lead ?? null },
        steps: [
          tag("lg-tag", TAG),
          ...move(ctx, "lg-deal", "new"),
          ...(ctx.settings.sendResourceEmail ? [deliveryEmail] : []),
          notify("lg-notify", "New lead: {{contact.name}}", "{{contact.name}} ({{contact.email}}, {{contact.phone}}) opted in on {{funnel.name}}."),
        ],
      }),
    },
    stageWorkflow("won", "Paid: deal to Won", "order_paid", "won"),
  ],
  checklist: ({ settings: s }) => [
    { key: "resource", label: "Add the lead magnet: a link or a file from the Library", detail: "The download button on the thank-you page and the delivery email use it.", done: s.resourceLink !== "" },
    { key: "copy", label: "Write the opt-in page: headline, what they get and an image", detail: "Replace the [square brackets]." },
    { key: "pixel", label: "Pick the Meta pixel (dataset) on the Tracking tab", detail: "The form then sends Meta's Lead event (browser and Conversions API).", done: s.metaDatasetId !== "" },
    { key: "publish", label: "Publish the funnel" },
  ],
};
