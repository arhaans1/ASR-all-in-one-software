import type { FormField, FormPurpose } from "../form-schema";
import type { FunnelSettings, FunnelKind } from "../funnel-settings";
import type { PageContent, Section } from "../page-schema";
import type { ExitGoal, WorkflowStep, WorkflowTrigger as Trigger } from "../workflow-schema";

/**
 * A funnel template is typed data: what to create (pipeline, forms, pages, workflows, tags) and
 * the setup checklist. Builders get the ids of what was already created so they can link it up.
 * See docs/FUNNELS.md.
 */

/** Ids of what instantiation created so far, by the template's own keys. */
export type TemplateIds = {
  subAccountId: string;
  pipelineId: string | null;
  stages: Record<string, string>;
  webinarId: string | null;
  forms: Record<string, string>;
  /** Page step key → its public path, e.g. "/p/<account>/<slug>". */
  pagePaths: Record<string, string>;
};

export type TemplateContext = { funnelName: string; settings: FunnelSettings; ids: TemplateIds };

export type TemplateForm = {
  key: string;
  name: string;
  fields: FormField[];
  submitLabel: string;
  successMessage: string;
  tags: string[];
  /** After submitting, go to this page step (e.g. the thank-you page)… */
  redirectStep?: string;
  /** …or to the link in this setting, e.g. the checkout (kept in sync when settings change). */
  redirectSetting?: "offerLink" | "upsellLink" | "resourceLink";
  /** Disqualified answers go to this page step. The rules themselves are left for the user to set. */
  disqualifyStep?: string;
  /** Multi-step forms: save the lead after the first step (form setting saveFirstStep). */
  saveFirstStep?: boolean;
  /** What the form is for (form setting purpose); its Meta event follows (FORM_PURPOSE_EVENTS). Default: an opt-in (Lead). */
  purpose?: FormPurpose;
};

export type TemplateStep = {
  key: string;
  name: string;
  kind: "page" | "form" | "calendar" | "checkout" | "webinar" | "link";
  /** Page steps: the URL slug after the funnel's own slug ("" = the funnel's slug itself). */
  slugSuffix?: string;
  /**
   * Page steps: the page content (sections without ids). `popupForm`: the form key buttons linking to "#popup" open.
   * "{{step.<key>}}" in it becomes that page step's address once every page exists.
   */
  page?: (ctx: TemplateContext) => { title: string; theme?: Partial<PageContent["theme"]>; sections: Section[]; popupForm?: string; popup?: { heading: string; subheading: string } };
  /** Link steps: the link (merge tags allowed, e.g. "{{funnel.offer_link}}"). */
  url?: string;
};

export type TemplateWorkflow = {
  key: string;
  name: string;
  build: (ctx: TemplateContext) => { trigger: Trigger; steps: WorkflowStep[]; exitOn?: ExitGoal[] };
};

export type ChecklistItem = {
  key: string;
  label: string;
  detail?: string;
  /** Worked out from the settings (true/false), or undefined for items the user ticks off. */
  done?: boolean;
  /** Not built yet in this template (shown as "to do", never faked). */
  todo?: boolean;
};

export type WhatsAppTemplateSpec = { name: string; category: "UTILITY" | "MARKETING"; body: string; example: string[] };

export type FunnelTemplate = {
  type: FunnelKind;
  /** false: a scaffold with parts marked "to do" in its checklist. */
  ready: boolean;
  defaults: (now: Date) => Partial<FunnelSettings>;
  tags: string[];
  pipeline?: { stages: { key: string; name: string }[] };
  /**
   * Make the funnel's own product (one-time, INR, Razorpay, at the funnel's price; archived until the funnel is
   * published) and use its checkout as the offer link. After paying, buyers go to `redirectStep`'s page.
   */
  product?: { name: (ctx: TemplateContext) => string; redirectStep: string };
  /** Create a linked live webinar (any room: with Zoom or Meet it records attendance through the tracked join link) with its built-in reminder emails off. */
  webinar?: boolean;
  forms: TemplateForm[];
  steps: TemplateStep[];
  workflows: TemplateWorkflow[];
  checklist: (ctx: { settings: FunnelSettings; webinarId: string | null }) => ChecklistItem[];
  whatsappTemplates?: WhatsAppTemplateSpec[];
};
