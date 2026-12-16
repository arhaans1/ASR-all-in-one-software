/**
 * Project templates: the phases and tasks listed on a new project when a funnel type is picked.
 * Wording follows the "Total Deliverables" of ASR Media Pro's On-Boarding Worksheet.
 */
import { z } from "zod";
import { isFunnelKind } from "./funnel-settings";
import type { DueAnchor, TaskOwner } from "./project-progress";

/** The funnel the agency builds for a client (docs/ONBOARDING-REVAMP.md). The project is named after its longName. */
export const FUNNEL_TYPES = [
  { value: "free_webinar", label: "Free webinar", longName: "Free Webinar Funnel" },
  { value: "paid_webinar", label: "Paid webinar", longName: "Paid Webinar Funnel" },
  { value: "vsl_call", label: "VSL call booking", longName: "VSL Call Booking Funnel" },
  { value: "paid_vsl_call", label: "Paid VSL call booking", longName: "Paid VSL Call Booking Funnel" },
  { value: "long_form_call", label: "Long-form call booking", longName: "Long-form Call Booking Funnel" },
  { value: "paid_long_form_call", label: "Paid long-form call booking", longName: "Paid Long-form Call Booking Funnel" },
  { value: "cam", label: "CAM", longName: "CAM Funnel" },
  { value: "lead_magnet", label: "Lead magnet", longName: "Lead Magnet Funnel" },
  { value: "lead_gen", label: "Lead generation", longName: "Lead Generation Funnel" },
  { value: "blank", label: "Start from scratch", longName: "Custom Funnel" },
] as const;

export type FunnelType = (typeof FUNNEL_TYPES)[number]["value"];
export const FUNNEL_TYPE_VALUES = FUNNEL_TYPES.map((f) => f.value) as [FunnelType, ...FunnelType[]];

/** Spellings from before the seven types (MCP callers may still send them). */
const LEGACY_FUNNEL_TYPES: Record<string, FunnelType> = { VSL: "vsl_call", Webinar: "free_webinar", CAM: "cam" };

export const isFunnelType = (v: unknown): v is FunnelType => FUNNEL_TYPES.some((f) => f.value === v);
/** A funnel type from a form or an API value (old spellings included), or null. */
export const toFunnelType = (v: unknown): FunnelType | null => (isFunnelType(v) ? v : typeof v === "string" ? (LEGACY_FUNNEL_TYPES[v] ?? null) : null);
export const funnelLabel = (v?: string | null) => FUNNEL_TYPES.find((f) => f.value === v)?.label ?? null;
/** The project name for a funnel type, e.g. "Free Webinar Funnel". */
export const funnelProjectName = (v: FunnelType) => FUNNEL_TYPES.find((f) => f.value === v)!.longName;

export const PROJECT_STATUSES = [
  { value: "onboarding", label: "Onboarding" },
  { value: "in_progress", label: "In progress" },
  { value: "pending_approval", label: "Pending approval" },
  { value: "ready_to_launch", label: "Ready to launch" },
  { value: "launched", label: "Launched" },
  { value: "on_hold", label: "On hold" },
  { value: "closed", label: "Closed" },
  { value: "archived", label: "Archived" },
] as const;

export type ProjectStatus = (typeof PROJECT_STATUSES)[number]["value"];
export const isProjectStatus = (v: unknown): v is ProjectStatus => PROJECT_STATUSES.some((s) => s.value === v);
export const projectStatusLabel = (v: string) => PROJECT_STATUSES.find((s) => s.value === v)?.label ?? v;
/** Statuses that count as active work (the rest are paused or finished). */
export const ACTIVE_PROJECT_STATUSES: readonly string[] = ["onboarding", "in_progress", "pending_approval", "ready_to_launch", "launched"];
/** The agency's project board, left to right (archived projects aren't on it). */
export const BOARD_PROJECT_STATUSES: readonly ProjectStatus[] = ["onboarding", "in_progress", "pending_approval", "ready_to_launch", "launched", "on_hold", "closed"];
/** Projects the client no longer sees on their onboarding page. */
export const FINISHED_PROJECT_STATUSES: readonly ProjectStatus[] = ["closed", "archived"];

export interface TemplateTask {
  name: string;
  owner: TaskOwner;
  isOnboarding?: boolean;
  isApproval?: boolean;
  taskKey?: string;
  /** Business days after work starts (onboarding complete) when it starts, and how many it takes. */
  startDays?: number;
  durationDays?: number;
  /** The name of an earlier task of the template it waits for. */
  dependsOn?: string;
}

export interface TemplatePhase {
  name: string;
  tasks: TemplateTask[];
  dueAfter?: DueAnchor;
  dueDays?: number;
}

const step = (taskKey: string, name: string): TemplateTask => ({ name, owner: "client", isOnboarding: true, taskKey });
const team = (name: string): TemplateTask => ({ name, owner: "team" });
const client = (taskKey: string, name: string): TemplateTask => ({ name, owner: "client", taskKey });

/**
 * Everything we need from the client before work starts, shared by every funnel type: the seven things the onboarding
 * form collects. The form ticks each one itself; the project overview is locked for the client until all are done.
 */
const CLIENT_ONBOARDING: TemplatePhase = {
  name: "Client Onboarding",
  tasks: [
    step("fill_worksheet", "Fill in the onboarding form"),
    step("upload_logo", "Upload your logo"),
    step("upload_images", "Upload your photos"),
    step("upload_testimonials", "Upload testimonials & case studies"),
    step("meta_access", "Give us Meta Ads access"),
    step("payment_gateway", "Share your Razorpay keys or login"),
    step("domain_access", "Share your domain login or DNS access"),
  ],
};

/**
 * The approved funnel-type checklists (docs/ONBOARDING-REVAMP.md "Built-in funnel types"). Every type has the shared
 * Client Onboarding phase, then Research & Strategy, then its own phases, and ends with Launch. Task keys stay on the
 * tasks features look up (the approval, recordings and launch hand-over: project-guides.ts).
 */
const RESEARCH: TemplatePhase = {
  name: "Research & Strategy",
  dueAfter: "onboarding",
  dueDays: 3,
  tasks: [team("Welcome call with the client"), team("Market research"), team("Audience and customer research"), team("Competitor research")],
};

/** Copy and scripts: due 3 business days after onboarding (the client approves inside it, or in its own phase). */
const creation = (name: string, tasks: TemplateTask[]): TemplatePhase => ({ name, dueAfter: "onboarding", dueDays: 3, tasks });
/** Work that follows the client's approval: due 5 business days after it. */
const afterApproval = (name: string, tasks: TemplateTask[]): TemplatePhase => ({ name, dueAfter: "approval", dueDays: 5, tasks });
const approval = (name: string, taskKey = "approve_copy"): TemplateTask => ({ name, owner: "client", isApproval: true, taskKey });
/** Lead magnet, Lead generation and Start from scratch keep a phase of its own for the approval (no due date). */
const approvalPhase = (name: string): TemplatePhase => ({ name: "Client Approval", tasks: [approval(name)] });

const CREATIVES = afterApproval("Ad Creatives", [team("Video ad scripts"), team("Image ad copy"), team("Image ad creatives")]);
const NURTURE_COPY = team("Nurture and reminder sequences copy");
const NURTURE_SETUP = team("Nurture and reminder sequences setup");
const PAYMENTS = team("Payment gateway integration and test payment");
const DQ_QUESTIONNAIRE = team("Call-booking qualification questionnaire (application form with DQ logic)");
const DQ_FORM = team("Qualification form with DQ logic");
const PAID_CALENDAR = team("Paid booking calendar (payment before the call)");
const RECORD_VSL = client("record_vsl", "Record your VSL");
const RECORD_ADS = client("record_video_ads", "Record your video ads");
const RECORD_WEBINAR = client("record_webinar", "Record your webinar (when applicable: recorded webinar; live and recorded formats are both supported)");
const recording = (...tasks: TemplateTask[]): TemplatePhase => ({ name: "Recording", tasks });

/** Before launch the client connects their accounts, pays for the software and gets the demo; the team sets up tracking and the ads. */
const LAUNCH: TemplatePhase = {
  name: "Launch",
  tasks: [
    client("connect_accounts", "Connect Google, WhatsApp, Google Meet and Zoom"),
    client("software_payment", "Complete software payment"),
    client("ghl_handover", "Provide software-access demo"),
    { name: "Set up Pixel dataset and Microsoft Clarity", owner: "team", taskKey: "clarity_setup" },
    team("Set up and launch the ad campaign"),
  ],
};

const FREE_WEBINAR: TemplatePhase[] = [
  CLIENT_ONBOARDING,
  RESEARCH,
  creation("Webinar Creation", [team("Webinar offer"), team("Webinar script"), team("Webinar PPT"), approval("Client approval"), team("Webinar landing-page copy"), NURTURE_COPY]),
  CREATIVES,
  afterApproval("Funnel Build", [team("Full funnel construction (landing page, thank you)"), team("YouTube Live setup"), NURTURE_SETUP]),
  recording(RECORD_ADS, RECORD_WEBINAR),
  LAUNCH,
];

const PAID_WEBINAR: TemplatePhase[] = [
  CLIENT_ONBOARDING,
  RESEARCH,
  creation("Webinar Creation", [team("Webinar offer"), team("Webinar script"), team("Webinar PPT"), approval("Client approval"), team("Webinar landing-page copy"), team("Order bump and upsell copy"), NURTURE_COPY]),
  CREATIVES,
  afterApproval("Funnel Build", [team("Full funnel construction (sales page, checkout, upsell, thank you)"), team("YouTube Live setup"), PAYMENTS, NURTURE_SETUP]),
  recording(RECORD_ADS, RECORD_WEBINAR),
  LAUNCH,
];

const VSL_CALL: TemplatePhase[] = [
  CLIENT_ONBOARDING,
  RESEARCH,
  creation("VSL & Offer Creation", [team("Offer"), team("VSL script"), team("Landing page copy"), NURTURE_COPY, DQ_QUESTIONNAIRE, approval("Client approval (offer, VSL script, landing page, questionnaire)")]),
  CREATIVES,
  afterApproval("Funnel Build", [team("Full funnel construction (landing page, VSL, thank you)"), team("Calendar integration"), DQ_FORM, NURTURE_SETUP]),
  recording(RECORD_VSL, RECORD_ADS),
  LAUNCH,
];

const PAID_VSL_CALL: TemplatePhase[] = [
  CLIENT_ONBOARDING,
  RESEARCH,
  creation("VSL & Offer Creation", [
    team("Offer"),
    team("VSL script"),
    team("Landing page copy"),
    team("Paid booking offer and checkout copy"),
    NURTURE_COPY,
    DQ_QUESTIONNAIRE,
    approval("Client approval (offer, VSL script, landing page, checkout copy, questionnaire)"),
  ]),
  CREATIVES,
  afterApproval("Funnel Build", [team("Full funnel construction (landing page, VSL, checkout, thank you)"), PAID_CALENDAR, PAYMENTS, DQ_FORM, NURTURE_SETUP]),
  recording(RECORD_VSL, RECORD_ADS),
  LAUNCH,
];

/** Long-form: the video ad scripts, image ad copy and sequences are written with the sales letter, so Ad Creatives is only the designs. */
const LONG_FORM_COPY = team("Writing of video ad scripts, image ad copy, nurture sequences and reminders");
const LONG_FORM_APPROVAL = approval("Client approval (offer, sales letter, ad copy, sequences, questionnaire)");
const LONG_FORM_CREATIVES = afterApproval("Ad Creatives", [team("Image ad creatives")]);

const LONG_FORM_CALL: TemplatePhase[] = [
  CLIENT_ONBOARDING,
  RESEARCH,
  creation("Offer & Copy Creation", [team("Offer"), team("Page copywriting (long-form sales letter)"), LONG_FORM_COPY, DQ_QUESTIONNAIRE, LONG_FORM_APPROVAL]),
  LONG_FORM_CREATIVES,
  afterApproval("Funnel Build", [team("Long-form page design (sales letter, application, thank you)"), team("Calendar integration"), DQ_FORM, NURTURE_SETUP]),
  recording(RECORD_ADS),
  LAUNCH,
];

const PAID_LONG_FORM_CALL: TemplatePhase[] = [
  CLIENT_ONBOARDING,
  RESEARCH,
  creation("Offer & Copy Creation", [team("Offer"), team("Page copywriting (long-form sales letter)"), team("Paid booking offer and checkout copy"), LONG_FORM_COPY, DQ_QUESTIONNAIRE, LONG_FORM_APPROVAL]),
  LONG_FORM_CREATIVES,
  afterApproval("Funnel Build", [team("Full funnel construction (sales letter, application, checkout, thank you)"), PAID_CALENDAR, PAYMENTS, DQ_FORM, NURTURE_SETUP]),
  recording(RECORD_ADS),
  LAUNCH,
];

/** CAM: research due 3 business days after onboarding (the outline goes for approval in that window); the rest 5 days after approval. */
const CAM: TemplatePhase[] = [
  CLIENT_ONBOARDING,
  RESEARCH,
  afterApproval("Course Creation", [
    team("Create the course outline (modules, value bombs, and bonuses)"),
    approval("Review and approve the course outline", "approve_course_outline"),
    team("Create course PPT decks"),
    team("Create bonus assets"),
  ]),
  afterApproval("Copy & Creatives", [team("Sales page copy"), team("Nurture sequences"), team("Product mockups and LMS banners"), team("Image ad copy and video ad scripts"), team("Image ad design")]),
  afterApproval("Build & Setup", [
    team("Set up LMS and community"),
    team("Build the entire sales funnel"),
    team("Build the entire assessment call booking funnel"),
    team("Payment gateway integration"),
    team("Quality and analysis check"),
  ]),
  recording(RECORD_VSL, client("record_course_videos", "Record your course videos"), RECORD_ADS),
  LAUNCH,
];

const LEAD_MAGNET: TemplatePhase[] = [
  CLIENT_ONBOARDING,
  RESEARCH,
  creation("Lead Magnet & Copy", [team("Lead magnet outline"), team("Opt-in page copy"), team("Delivery email")]),
  approvalPhase("Review and approve the lead magnet outline and opt-in copy"),
  afterApproval("Lead Magnet Creation", [team("Create the lead magnet (guide, checklist or mini-course)"), team("Lead magnet mockup")]),
  CREATIVES,
  afterApproval("Funnel Build", [team("Opt-in and thank-you page design"), team("Lead magnet delivery automation"), team("Nurture sequence")]),
  LAUNCH,
];

const LEAD_GEN: TemplatePhase[] = [
  CLIENT_ONBOARDING,
  RESEARCH,
  creation("Offer & Copy", [team("Lead magnet or free offer"), team("Opt-in page copy"), team("Thank-you page and delivery email")]),
  approvalPhase("Review and approve the opt-in page copy and the free offer"),
  CREATIVES,
  afterApproval("Funnel Build", [team("Opt-in and thank-you page design"), team("Lead form, pipeline stage and team alert"), team("Nurture sequence")]),
  LAUNCH,
];

const BLANK: TemplatePhase[] = [
  CLIENT_ONBOARDING,
  RESEARCH,
  creation("Plan & Copy", [team("Map the funnel steps"), team("Page copy")]),
  approvalPhase("Review and approve the funnel plan and copy"),
  CREATIVES,
  afterApproval("Funnel Build", [team("Build and connect the funnel pages"), team("Forms, automations and follow-ups")]),
  LAUNCH,
];

export const PROJECT_TEMPLATES: Record<FunnelType, TemplatePhase[]> = {
  free_webinar: FREE_WEBINAR,
  paid_webinar: PAID_WEBINAR,
  vsl_call: VSL_CALL,
  paid_vsl_call: PAID_VSL_CALL,
  long_form_call: LONG_FORM_CALL,
  paid_long_form_call: PAID_LONG_FORM_CALL,
  cam: CAM,
  lead_magnet: LEAD_MAGNET,
  lead_gen: LEAD_GEN,
  blank: BLANK,
};

export const templateTaskCount = (type: FunnelType) => PROJECT_TEMPLATES[type].reduce((n, p) => n + p.tasks.length, 0);

// ── Funnel types per agency (docs/ONBOARDING-REVAMP.md §9) ─────────────────────────────────────────────────────────

/** A phase of a funnel type's template as the agency edits it: the shared Client Onboarding phase isn't part of it. */
export type FunnelTypePhase = {
  name: string;
  dueAfter?: DueAnchor;
  dueDays?: number;
  tasks: FunnelTypeTask[];
};

/**
 * A task of a funnel type's template. Timing and order (docs/ONBOARDING-REVAMP.md "Task timing and order"): it starts
 * `startDays` business days after work starts (onboarding complete) and takes `durationDays`; `dependsOn` names an
 * earlier task of the template (one no other task shares) that must be done before it can be ticked.
 */
export type FunnelTypeTask = { name: string; owner: TaskOwner; isApproval?: boolean; taskKey?: string; startDays?: number; durationDays?: number; dependsOn?: string };

/** A template task as stored: empty optional fields dropped so the JSON stays small and stable. */
export const cleanTemplateTask = (t: { name: string; owner: TaskOwner; isApproval?: boolean; taskKey?: string; startDays?: number | null; durationDays?: number | null; dependsOn?: string | null }): FunnelTypeTask => ({
  name: t.name,
  owner: t.owner,
  ...(t.isApproval ? { isApproval: true } : {}),
  ...(t.taskKey ? { taskKey: t.taskKey } : {}),
  ...(t.startDays !== undefined && t.startDays !== null ? { startDays: t.startDays } : {}),
  ...(t.durationDays !== undefined && t.durationDays !== null ? { durationDays: t.durationDays } : {}),
  ...(t.dependsOn?.trim() ? { dependsOn: t.dependsOn.trim() } : {}),
});

/** A funnel type an agency's accounts can pick: the agency's own, or the built-in list until it customises. */
export type AgencyFunnelType = {
  key: string;
  name: string;
  /** The launched project's name. */
  projectName: string;
  /** The funnel builder's type for "Create funnel" (FUNNEL_KINDS), or null. */
  builderType: string | null;
  template: FunnelTypePhase[];
  archived: boolean;
};

/** The shared Client Onboarding phase every launched project starts with (later: the agency's onboarding steps). */
export const ONBOARDING_PHASE: TemplatePhase = CLIENT_ONBOARDING;

const withoutOnboarding = (phases: TemplatePhase[]): FunnelTypePhase[] =>
  phases
    .filter((p) => !p.tasks.some((t) => t.isOnboarding))
    .map((p) => ({
      name: p.name,
      ...(p.dueAfter ? { dueAfter: p.dueAfter } : {}),
      ...(p.dueDays !== undefined ? { dueDays: p.dueDays } : {}),
      tasks: p.tasks.map(cleanTemplateTask),
    }));

/** The built-in list: what an agency uses before it customises, and what "Customise" copies. */
export const BUILTIN_FUNNEL_TYPES: AgencyFunnelType[] = FUNNEL_TYPES.map((f) => ({
  key: f.value,
  name: f.label,
  projectName: f.longName,
  builderType: isFunnelKind(f.value) ? f.value : null,
  template: withoutOnboarding(PROJECT_TEMPLATES[f.value]),
  archived: false,
}));

/** Built-in types an agency's own list doesn't have (added later, or archived and deleted): "Add" puts them back. */
export const missingBuiltinFunnelTypes = (types: readonly Pick<AgencyFunnelType, "key">[]): AgencyFunnelType[] =>
  BUILTIN_FUNNEL_TYPES.filter((b) => !types.some((t) => t.key === b.key));

/** A funnel type key from a form or an API value: old spellings mapped, otherwise the key itself when well-formed. */
export const normalizeFunnelKey = (v: unknown): string | null =>
  typeof v !== "string" || v === "" ? null : (LEGACY_FUNNEL_TYPES[v] ?? (/^[a-z][a-z0-9_]{1,63}$/.test(v) ? v : null));

/** The tasks a funnel type's project gets, not counting the onboarding steps. */
export const funnelTypeTaskCount = (t: Pick<AgencyFunnelType, "template">) => t.template.reduce((n, p) => n + p.tasks.length, 0);

/** A funnel type as the pickers show it. */
export type FunnelTypeChoice = { key: string; name: string; projectName: string; taskCount: number; archived: boolean };
export const funnelTypeChoices = (types: readonly AgencyFunnelType[]): FunnelTypeChoice[] =>
  types.map((t) => ({ key: t.key, name: t.name, projectName: t.projectName, taskCount: funnelTypeTaskCount(t), archived: t.archived }));

/** The funnel type's name from a list (archived included), or the built-in name, or null. */
export const funnelTypeName = (types: readonly Pick<AgencyFunnelType, "key" | "name">[], key: string | null | undefined) =>
  key ? (types.find((t) => t.key === key)?.name ?? funnelLabel(key)) : null;

const taskInput = z.object({
  name: z.string().trim().min(1, "Name every task").max(300, "Task names can be up to 300 characters"),
  owner: z.enum(["team", "client"]),
  isApproval: z.boolean().optional(),
  taskKey: z
    .string()
    .regex(/^[a-z0-9_]{1,60}$/)
    .optional(),
  startDays: z.number().int().min(0, "Start days can't be negative").max(365, "A task starts at most 365 days in").nullish(),
  durationDays: z.number().int().min(1, "A task takes at least 1 day").max(365, "A task takes up to 365 days").nullish(),
  dependsOn: z.string().trim().max(300).nullish(),
});

/** A funnel type's template as saved (the database checks it again). */
export const funnelTemplateInput = z
  .array(
    z.object({
      name: z.string().trim().min(1, "Name every phase").max(120, "Phase names can be up to 120 characters"),
      dueAfter: z.enum(["onboarding", "approval"]).optional(),
      dueDays: z.number().int().min(0, "Due days can't be negative").max(365, "Due days can be up to 365").optional(),
      tasks: z.array(taskInput).max(100, "Up to 100 tasks in a phase"),
    }),
  )
  .max(30, "Up to 30 phases")
  .superRefine((phases, ctx) => {
    // "Depends on": an earlier task, named once (the database checks it too).
    const names = phases.flatMap((p) => p.tasks.map((t) => t.name.trim()));
    let i = 0;
    for (const p of phases)
      for (const t of p.tasks) {
        const dep = t.dependsOn?.trim();
        if (dep) {
          const at = names.indexOf(dep);
          if (at < 0 || at >= i) ctx.addIssue({ code: "custom", message: `"${t.name}" can only wait for a task listed before it` });
          else if (names.filter((n) => n === dep).length > 1) ctx.addIssue({ code: "custom", message: `Two tasks are called "${dep}": rename one so "${t.name}" knows which to wait for` });
        }
        i++;
      }
  });

/** Drops empty optional fields so the stored JSON stays small and stable. */
export function cleanFunnelTemplate(phases: z.output<typeof funnelTemplateInput>): FunnelTypePhase[] {
  return phases.map((p) => ({
    name: p.name,
    ...(p.dueAfter ? { dueAfter: p.dueAfter } : {}),
    ...(p.dueDays !== undefined ? { dueDays: p.dueDays } : {}),
    tasks: p.tasks.map(cleanTemplateTask),
  }));
}
