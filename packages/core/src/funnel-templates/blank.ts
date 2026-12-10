import type { FunnelTemplate } from "./types";

/**
 * Start from scratch (docs/FUNNELS.md "Start from scratch"): a funnel with no fixed steps, pipeline, forms or
 * automations. The admin adds steps (each a page of a type: opt-in, sales, order, upsell, thank-you, booking, webinar
 * registration, watch page or custom, starting blank, from a starter layout or as a copy of one of the account's pages),
 * names, reorders, duplicates and removes them (funnel-steps.ts).
 */
export const blank: FunnelTemplate = {
  type: "blank",
  ready: true,
  defaults: () => ({ timezone: "Asia/Kolkata", whatsappChannel: "none" }),
  tags: [],
  forms: [],
  steps: [],
  workflows: [],
  checklist: () => [
    { key: "steps", label: "Add your steps", detail: "Overview → Add step: pick the page type and start blank, from a starter layout or from one of your pages." },
    { key: "pages", label: "Build each page", detail: "Edit page on each step. Add a form section to collect leads; its next step is where people go after submitting." },
    { key: "publish", label: "Publish the funnel" },
  ],
};
