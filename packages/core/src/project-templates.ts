/**
 * Project templates: the phases and tasks listed on a new project when a funnel type is picked.
 * Wording follows the "Total Deliverables" of ASR Media Pro's On-Boarding Worksheet.
 */
import type { DueAnchor, TaskOwner } from "./project-progress";

export const FUNNEL_TYPES = [
  { value: "VSL", label: "VSL funnel", longName: "VSL Funnel" },
  { value: "Webinar", label: "Webinar funnel", longName: "Webinar Funnel" },
  { value: "CAM", label: "CAM funnel", longName: "Community Ascension Model" },
] as const;

export type FunnelType = (typeof FUNNEL_TYPES)[number]["value"];

export const isFunnelType = (v: unknown): v is FunnelType => FUNNEL_TYPES.some((f) => f.value === v);
export const funnelLabel = (v?: string | null) => FUNNEL_TYPES.find((f) => f.value === v)?.label ?? null;

export const PROJECT_STATUSES = [
  { value: "onboarding", label: "Onboarding" },
  { value: "in_progress", label: "In progress" },
  { value: "pending_approval", label: "Pending approval" },
  { value: "launched", label: "Launched" },
  { value: "on_hold", label: "On hold" },
  { value: "closed", label: "Closed" },
  { value: "archived", label: "Archived" },
] as const;

export type ProjectStatus = (typeof PROJECT_STATUSES)[number]["value"];
export const isProjectStatus = (v: unknown): v is ProjectStatus => PROJECT_STATUSES.some((s) => s.value === v);
export const projectStatusLabel = (v: string) => PROJECT_STATUSES.find((s) => s.value === v)?.label ?? v;
/** Statuses that count as active work (the rest are paused or finished). */
export const ACTIVE_PROJECT_STATUSES: readonly string[] = ["onboarding", "in_progress", "pending_approval", "launched"];
/** The agency's project board, left to right (archived projects aren't on it). */
export const BOARD_PROJECT_STATUSES: readonly ProjectStatus[] = ["onboarding", "in_progress", "pending_approval", "launched", "on_hold", "closed"];
/** Projects the client no longer sees on their onboarding page. */
export const FINISHED_PROJECT_STATUSES: readonly ProjectStatus[] = ["closed", "archived"];

export interface TemplateTask {
  name: string;
  owner: TaskOwner;
  isOnboarding?: boolean;
  isApproval?: boolean;
  taskKey?: string;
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

/** Everything we need from the client before work starts. Shared by every funnel type. */
const CLIENT_ONBOARDING: TemplatePhase = {
  name: "Client Onboarding",
  tasks: [
    step("watch_welcome", "Watch the welcome video"),
    step("watch_video", "Watch the worksheet fill-up guide"),
    step("fill_worksheet", "Fill in the On-Boarding Worksheet"),
    step("upload_logo", "Upload your logo"),
    step("upload_images", "Upload your photos"),
    step("upload_testimonials", "Upload testimonials & case studies"),
    step("meta_access", "Give us Meta Ads access"),
    step("payment_gateway", "Share your Razorpay keys or login"),
    step("domain_access", "Share your domain login or DNS access"),
  ],
};

/** Before launch the client connects their accounts, pays for the software and takes over their account. */
const LAUNCH_HANDOVER: TemplateTask[] = [
  client("connect_accounts", "Connect your Gmail, WhatsApp and Google Meet / Zoom"),
  client("software_payment", "Complete the software payment"),
  client("ghl_handover", "Software access handover and demo"),
];

const CLARITY_SETUP: TemplateTask = { name: "Install Microsoft Clarity and connect it to the landing page", owner: "team", taskKey: "clarity_setup" };

/** CAM: research due 3 business days after onboarding (the outline goes for approval in that window); the rest 5 days after approval. */
const CAM: TemplatePhase[] = [
  CLIENT_ONBOARDING,
  {
    name: "Research & Strategy",
    dueAfter: "onboarding",
    dueDays: 3,
    tasks: [team("Welcome call with the client"), team("Conduct market research"), team("Conduct audience and customer research"), team("Competitor research")],
  },
  {
    name: "Course Creation",
    dueAfter: "approval",
    dueDays: 5,
    tasks: [
      team("Create the course outline (modules, value bombs, and bonuses)"),
      { name: "Review and approve the course outline", owner: "client", isApproval: true, taskKey: "approve_course_outline" },
      team("Create course PPT decks"),
      team("Create bonus assets"),
    ],
  },
  {
    name: "Copy & Creatives",
    dueAfter: "approval",
    dueDays: 5,
    tasks: [team("Sales page copy"), team("Nurture sequences"), team("Product mockups and LMS banners"), team("Image ad copy and video ad scripts"), team("Image ad design")],
  },
  {
    name: "Build & Setup",
    dueAfter: "approval",
    dueDays: 5,
    tasks: [
      team("Set up LMS and community"),
      team("Build the entire sales funnel"),
      team("Build the entire assessment call booking funnel"),
      team("Payment gateway integration"),
      team("Quality and analysis check"),
    ],
  },
  {
    name: "Recording & Launch",
    tasks: [
      client("record_vsl", "Record your VSL"),
      client("record_course_videos", "Record your course videos"),
      client("record_video_ads", "Record your video ads"),
      ...LAUNCH_HANDOVER,
      team("Set up the pixel"),
      CLARITY_SETUP,
      team("Set up the ad campaign"),
      team("Launch ad campaigns"),
    ],
  },
];

const copyApproval = (name: string): TemplatePhase => ({
  name: "Client Approval",
  tasks: [{ name, owner: "client", isApproval: true, taskKey: "approve_copy" }],
});

const VSL: TemplatePhase[] = [
  CLIENT_ONBOARDING,
  { name: "Copy & Script", dueAfter: "onboarding", dueDays: 3, tasks: [team("Welcome call with the client"), team("Landing page copy"), team("VSL script")] },
  copyApproval("Review and approve the landing page copy and VSL script"),
  { name: "Ad Creatives", dueAfter: "approval", dueDays: 5, tasks: [team("Video ad scripts"), team("Image ads")] },
  {
    name: "Funnel Build",
    dueAfter: "approval",
    dueDays: 5,
    tasks: [team("Full funnel design (LP, VSL, thank you)"), team("Calendar integration"), team("Qualification form with DQ logic"), team("Nurture and reminder sequences")],
  },
  { name: "Launch", tasks: [...LAUNCH_HANDOVER, CLARITY_SETUP, team("Ad launch")] },
];

const WEBINAR: TemplatePhase[] = [
  CLIENT_ONBOARDING,
  { name: "Copy & Script", dueAfter: "onboarding", dueDays: 3, tasks: [team("Welcome call with the client"), team("Webinar landing page copy"), team("Webinar script & PPT")] },
  copyApproval("Review and approve the landing page copy and webinar script"),
  { name: "Ad Creatives", dueAfter: "approval", dueDays: 5, tasks: [team("Video ad scripts"), team("Image ads")] },
  { name: "Funnel Build", dueAfter: "approval", dueDays: 5, tasks: [team("Full funnel design (LP, thank you)"), team("Zoom integration"), team("Nurture and reminder sequences")] },
  { name: "Launch", tasks: [...LAUNCH_HANDOVER, CLARITY_SETUP, team("Ad launch")] },
];

export const PROJECT_TEMPLATES: Record<FunnelType, TemplatePhase[]> = { CAM, VSL, Webinar: WEBINAR };

export const templateTaskCount = (type: FunnelType) => PROJECT_TEMPLATES[type].reduce((n, p) => n + p.tasks.length, 0);
