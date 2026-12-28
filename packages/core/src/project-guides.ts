/**
 * Guided steps: what the client sees for each known task (by task_key) in their onboarding view.
 * Agency-specific values (name, Meta Business ID, welcome video) come from the agency's settings;
 * folder and worksheet links come from the project.
 */

/** Where a step's button points: a link on the project, or the agency's welcome video. */
export type StepLinkSource = "drive" | "assets" | "video" | "form" | "welcome";

export interface StepAction {
  label: string;
  url?: string;
  source?: StepLinkSource;
  primary?: boolean;
}

export interface StepGuide {
  eyebrow: string;
  summary: string;
  bullets?: string[];
  numbered?: boolean;
  actions?: StepAction[];
  note?: string;
  /** Folder path inside the client's Drive. */
  where?: string;
  /** Play this link in the step itself. */
  embed?: StepLinkSource;
  copyValue?: { label: string; value: string };
  doneLabel: string;
}

export interface GuideContext {
  agencyName: string;
  metaBusinessId: string | null;
  /** The agency's own Meta access instructions and video (Agency settings › Client onboarding). */
  metaInstructions?: string | null;
  metaVideoUrl?: string | null;
  /** The account's onboarding steps, for the agency's link and custom steps (docs/ONBOARDING-REVAMP.md §9). */
  steps?: readonly { key: string; help?: string; url?: string }[];
}

const guides = (ctx: GuideContext): Record<string, StepGuide> => ({
  watch_welcome: {
    eyebrow: "Start here",
    summary: "A short video on how we will work together: what we need from you, what we build, and the timeline.",
    embed: "welcome",
    actions: [{ label: "Open the video in a new tab", source: "welcome" }],
    doneLabel: "I've watched the video",
  },
  watch_video: {
    eyebrow: "Before you fill the worksheet",
    summary: "A short video that shows you how to fill in the On-Boarding Worksheet, section by section. Watch it first, and keep it open while you fill the worksheet in.",
    embed: "video",
    actions: [{ label: "Open the video in a new tab", source: "video" }],
    doneLabel: "I've watched the guide",
  },
  fill_worksheet: {
    eyebrow: "About you and your business",
    summary: "This is where you tell us about you, your business and your offer. Please fill in every part you can. The more you share, the better everything we build for you will be.",
    bullets: [
      "General information: name, email, WhatsApp number and address",
      "Core information: your offer, target audience, competitors, mechanism and founder story",
      "Your low-ticket and high-ticket deliverables, with pricing and bonuses",
      "Any old funnel assets: webinar or VSL recordings, decks and sales-call recordings",
    ],
    actions: [
      { label: "Open the onboarding form", source: "form", primary: true },
      { label: "Watch the fill-up guide", source: "video" },
    ],
    where: "Your project › Onboarding form",
    doneLabel: "I've filled in the form",
  },
  upload_logo: {
    eyebrow: "Brand assets",
    summary: "Upload your logo so we can use it across your ads, pages and community. The highest-quality file you have is best: a PNG with a transparent background. Have an SVG or a design file? Put it in your assets folder.",
    actions: [
      { label: "Upload in the onboarding form", source: "form", primary: true },
      { label: "Open your assets folder", source: "assets" },
    ],
    where: "Your project › Onboarding form › Your files",
    doneLabel: "I've uploaded my logo",
  },
  upload_images: {
    eyebrow: "Brand assets",
    summary: "Add clear photos of you for the \"About\" and \"Meet the founder\" sections of your pages. A mix of professional and natural shots works well.",
    actions: [
      { label: "Upload in the onboarding form", source: "form", primary: true },
      { label: "Open your assets folder", source: "assets" },
    ],
    where: "Your project › Onboarding form › Your files",
    doneLabel: "I've uploaded my photos",
  },
  upload_testimonials: {
    eyebrow: "Proof",
    summary: "Share as many testimonials and case studies as you can. Upload screenshots and short videos in the onboarding form; voice notes and documents can go in your assets folder.",
    actions: [
      { label: "Upload in the onboarding form", source: "form", primary: true },
      { label: "Open your assets folder", source: "assets" },
    ],
    where: "Your project › Onboarding form › Your files",
    doneLabel: "I've uploaded my testimonials",
  },
  meta_access: {
    eyebrow: "Access",
    summary: `Add ${ctx.agencyName} as a partner on your Meta Business account so we can set up and run your ads.`,
    numbered: true,
    bullets: [
      "Open Business Settings › Partners using the button below.",
      "Click Partners → Add → Give a partner access to your assets.",
      ctx.metaBusinessId ? "Enter our Business ID (copy it below)." : "Enter our Business ID (your project manager will send it).",
      "Under Pages, select your page and switch on everything under Full Control.",
      "Under Instagram Accounts, select your account and give all permissions.",
      "Repeat for Ad Accounts and Datasets. If these do not exist yet, skip them; we will create them.",
      "Click Invite.",
    ],
    copyValue: ctx.metaBusinessId ? { label: `${ctx.agencyName} Business ID`, value: ctx.metaBusinessId } : undefined,
    actions: [
      { label: "Open Meta partner settings", url: "https://business.facebook.com/settings/partners", primary: true },
      ...(ctx.metaVideoUrl ? [{ label: "Watch how to do it", url: ctx.metaVideoUrl }] : []),
    ],
    note: ctx.metaInstructions || "Access to both your Facebook Page and your Instagram account is needed.",
    doneLabel: "I've given Meta access",
  },
  domain_access: {
    eyebrow: "Access",
    summary: "We need to connect your domain to your funnel pages. In the \"Your domain\" section of the onboarding form, add your domain name and where you bought it (GoDaddy, Hostinger, Namecheap and so on).",
    bullets: ["Prefer not to share a login? Choose \"Send me the DNS records\" and we will send you the records to add yourself."],
    actions: [{ label: "Open the onboarding form", source: "form", primary: true }],
    where: "Onboarding form › Your domain",
    doneLabel: "I've shared domain access",
  },
  payment_gateway: {
    eyebrow: "Access",
    summary: "So buyers can pay on your pages, add your Razorpay Key ID and Key Secret in the \"Payment gateway\" section of the onboarding form.",
    bullets: ["Not sure where to find the keys? Share your gateway login instead and our team will get them."],
    actions: [{ label: "Open the onboarding form", source: "form", primary: true }],
    where: "Onboarding form › Payment gateway",
    doneLabel: "I've shared Razorpay details",
  },
  approve_course_outline: {
    eyebrow: "Your approval",
    summary: "Your course outline is ready for you. Read it through and send any notes or changes to your project manager. Once you are happy with it, approve it here and we start on everything else.",
    bullets: ["Changes are easiest now, before the course, copy and pages are built on top of it.", "The rest of your project is due 5 business days after you approve."],
    actions: [{ label: "Open your Drive folder", source: "drive", primary: true }],
    where: "06 Low Ticket Course › Course Outline",
    doneLabel: "I approve the course outline",
  },
  approve_copy: {
    eyebrow: "Your approval",
    summary: "Your copy and script are ready for you. Read them through and send any notes or changes to your project manager. Once you are happy with them, approve here and we start on everything else.",
    bullets: ["Changes are easiest now, before the ads and pages are built on top of this copy.", "The rest of your project is due 5 business days after you approve."],
    actions: [{ label: "Open your Drive folder", source: "drive", primary: true }],
    where: "05 Strategy and Copy",
    doneLabel: "I approve the copy and script",
  },
  record_vsl: {
    eyebrow: "Recording",
    summary: "Record the VSL script we have written for you: horizontal 16:9, with a clip-on mic and your face well lit. Follow the Recording Guidelines in your folder, then upload the video.",
    actions: [{ label: "Open your Drive folder", source: "drive", primary: true }],
    where: "03 Funnel",
    doneLabel: "I've uploaded my VSL",
  },
  record_video_ads: {
    eyebrow: "Recording",
    summary: "Record each video-ad script we have written for you: vertical 9:16, on your phone, with a clip-on mic and your face well lit. Read the Recording Guidelines in your folder first.",
    actions: [{ label: "Open your Drive folder", source: "drive", primary: true }],
    where: "01 Ads › Video Ads",
    doneLabel: "I've uploaded my video ads",
  },
  record_webinar: {
    eyebrow: "Recording",
    summary: "Running a recorded webinar? Record it from the webinar script and slides we have prepared: horizontal 16:9, with a clip-on mic and your face well lit, then upload it. Going live on YouTube instead? Tick this off: we set up the live room with you.",
    actions: [{ label: "Open your Drive folder", source: "drive", primary: true }],
    where: "03 Funnel",
    doneLabel: "My webinar recording is uploaded (or I'm going live)",
  },
  record_course_videos: {
    eyebrow: "Recording",
    summary: "Record your lessons using the course outline as your map, then upload each one into its module folder. Name each file like \"Module 1 - Lesson 2 - Lesson Name\".",
    actions: [{ label: "Open your Drive folder", source: "drive", primary: true }],
    where: "06 Low Ticket Course › Modules",
    doneLabel: "I've uploaded my course videos",
  },
  connect_accounts: {
    eyebrow: "Before launch",
    summary: "Connect your Google account, WhatsApp, Google Meet and Zoom, so emails, messages and call links go out from your accounts.",
    bullets: ["Your project manager will send you the connection steps, or set it up with you on a short call."],
    doneLabel: "I've connected my accounts",
  },
  software_payment: {
    eyebrow: "Before launch",
    summary: "Pay for the software your funnel, emails and bookings run on, so everything stays live under your name after launch.",
    bullets: ["Your project manager will share the payment details. Message them if you have not received them."],
    doneLabel: "I've made the software payment",
  },
  ghl_handover: {
    eyebrow: "Before launch",
    summary: "We hand over your account and walk you through it on a short demo: your funnel, contacts, calendar and messages.",
    bullets: ["Sign in with your email when we send you the login link.", "Join the demo call with your project manager."],
    doneLabel: "I have my access and saw the demo",
  },
});

const FALLBACK: StepGuide = {
  eyebrow: "Your action",
  summary: "Complete this step and tick it off when you are done. If anything is unclear, message your project manager.",
  actions: [{ label: "Open your Drive folder", source: "drive" }],
  doneLabel: "Mark as done",
};

/** The agency's own link or custom onboarding step: its help line and link. */
function agencyStepGuide(step: { help?: string; url?: string }): StepGuide {
  return {
    eyebrow: "Onboarding",
    summary: step.help || "Complete this step and tick it off when you are done. If anything is unclear, message your project manager.",
    actions: step.url ? [{ label: "Open the link", url: step.url, primary: true }] : [],
    doneLabel: "Mark as done",
  };
}

export function guideFor(taskKey: string | null | undefined, ctx: GuideContext): StepGuide {
  const own = taskKey?.startsWith("step_") ? ctx.steps?.find((s) => s.key === taskKey) : undefined;
  if (own) return agencyStepGuide(own);
  return (taskKey && guides(ctx)[taskKey]) || FALLBACK;
}

/** Resolves a step's link source to a URL (the assets folder falls back to the main Drive folder). */
export function stepLink(
  source: StepLinkSource,
  links: { driveFolderUrl: string | null; assetsFolderUrl: string | null; startVideoUrl: string | null; worksheetUrl: string | null; welcomeVideoUrl: string | null; intakeUrl?: string | null },
): string | null {
  switch (source) {
    case "drive":
      return links.driveFolderUrl;
    case "assets":
      return links.assetsFolderUrl ?? links.driveFolderUrl;
    case "video":
      return links.startVideoUrl;
    case "form":
      return links.intakeUrl ?? links.worksheetUrl; // the in-app onboarding form, else an old Drive worksheet
    case "welcome":
      return links.welcomeVideoUrl ?? links.startVideoUrl;
  }
}
