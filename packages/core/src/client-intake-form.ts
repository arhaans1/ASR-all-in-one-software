/**
 * The onboarding intake form (replaces the On-Boarding Worksheet in Google Drive): its sections and questions, how
 * answers are checked, and how complete it is. Browser-safe, so the form, the team's Intake tab and the MCP connector
 * all read the same definition. Answers are stored as { [section]: { [field]: value } } in client_intake.answers.
 * Logins (kind "secret") are never part of the answers: they are sealed into client_intake_secrets.
 */
import { z } from "zod";
import { FILE_TYPES, storedFileType, type FileKind } from "./file-types";

export type IntakeSecretKind = "domain_login" | "domain_password" | "gateway_login" | "gateway_password" | "gateway_key_secret";

/** What a file question takes (docs/ONBOARDING-REVAMP.md "Onboarding form: file questions and conditions"). */
export const INTAKE_FILE_ACCEPTS = ["images", "media", "documents", "any"] as const;
export type IntakeFileAccept = (typeof INTAKE_FILE_ACCEPTS)[number];
export const INTAKE_FILE_ACCEPT_LABELS: Record<IntakeFileAccept, string> = {
  images: "Images",
  media: "Images and videos",
  documents: "Documents (PDF, Word, PowerPoint, Excel)",
  any: "Any file",
};
/** What a file is for a file question's `accept`: a picture, a video, a document (Office, PDF, text) or anything else. */
export type IntakeFileClass = "image" | "video" | "document" | "other";
export function intakeFileClass(mime: string, name = ""): IntakeFileClass {
  const { kind } = storedFileType({ mime, name });
  return kind === "image" || kind === "video" || kind === "document" ? kind : "other";
}
export const intakeFileAccepts = (accept: IntakeFileAccept, cls: IntakeFileClass): boolean =>
  accept === "any" || (accept === "images" && cls === "image") || (accept === "media" && (cls === "image" || cls === "video")) || (accept === "documents" && cls === "document");
const extensionsOf = (kinds: readonly FileKind[]) =>
  Object.entries(FILE_TYPES)
    .filter(([, t]) => kinds.includes(t.kind))
    .map(([ext]) => `.${ext}`)
    .join(",");
/** The file input's accept attribute for a file question (undefined: any file; the server refuses programs). */
export function intakeFileInputAccept(accept: IntakeFileAccept): string | undefined {
  if (accept === "any") return undefined;
  if (accept === "documents") return extensionsOf(["document"]);
  return accept === "images" ? `image/*,${extensionsOf(["image"])}` : `image/*,video/*,${extensionsOf(["image", "video"])}`;
}

export type IntakeColumn = { key: string; label: string; placeholder?: string };
export type IntakeField = {
  key: string;
  label: string;
  help?: string;
  placeholder?: string;
  /** Counted in the completion percent (optional questions aren't). */
  counted?: boolean;
  /** Shown only when another field of the same section has one of these values. */
  showIf?: { field: string; equals: string[] };
} & (
  | { kind: "text" | "email" | "tel" | "url" | "textarea" }
  | { kind: "select"; options: { value: string; label: string }[]; defaultValue?: string }
  /** Several choices (an agency's own question): the answer is a list of option values. */
  | { kind: "multiselect"; options: { value: string; label: string }[] }
  | { kind: "checkbox" }
  /**
   * Files (an agency's own question): uploaded into the Library, tagged with the question (IntakeQuestionFile); never
   * part of the saved answers. `accept`: images, media (images and MP4 / MOV videos), documents (PDF, Word, PowerPoint,
   * Excel) or any of those.
   */
  | { kind: "file"; accept: IntakeFileAccept; maxFiles: number }
  /** `examples` are placeholder rows: that many rows show from the start, each with its example (docs/ONBOARDING-REVAMP.md §3). */
  | { kind: "table"; columns: IntakeColumn[]; maxRows: number; examples?: Record<string, string>[] }
  /** A login: sealed into client_intake_secrets, never stored with the answers or shown again. */
  | { kind: "secret"; secret: IntakeSecretKind; password?: boolean }
  /** The payment gateway's secret key: saved with the account's payment keys (Payments › Connect), not here. */
  | { kind: "gateway_secret" }
);
export type IntakeSection = {
  key: string;
  title: string;
  description?: string;
  /** Only for people without a paid programme (Section E), or only for people with one. */
  showIf?: { section: string; field: string; equals: string[] };
  fields: IntakeField[];
};

const t = (key: string, label: string, extra: Partial<IntakeField> = {}): IntakeField => ({ key, label, kind: "text", counted: true, ...extra }) as IntakeField;
const long = (key: string, label: string, extra: Partial<IntakeField> = {}): IntakeField => ({ key, label, kind: "textarea", counted: true, ...extra }) as IntakeField;
const opt = (key: string, label: string, kind: "text" | "url" | "textarea" = "text", extra: Partial<IntakeField> = {}): IntakeField => ({ key, label, kind, ...extra }) as IntakeField;

export const INTAKE_SECTIONS: IntakeSection[] = [
  {
    key: "contact",
    title: "Your details",
    description: "How we reach you and where to send anything physical.",
    fields: [
      t("firstName", "First name"),
      t("lastName", "Last name"),
      { key: "email", label: "Email", kind: "email", counted: true },
      { key: "whatsapp", label: "WhatsApp number", kind: "tel", counted: true, placeholder: "+91 98765 43210" },
      long("address", "Address"),
      t("city", "City"),
      t("state", "State"),
      t("pincode", "Pincode"),
    ],
  },
  {
    key: "business",
    title: "Your business",
    description: "The brand name exactly as it should appear on your pages, and where people find you today.",
    fields: [
      t("brandName", "Exact brand name", { help: "Spelled and capitalised exactly as it should appear everywhere." }),
      opt("instagram", "Instagram", "url"),
      opt("facebook", "Facebook page", "url"),
      opt("youtube", "YouTube", "url"),
      opt("website", "Website", "url"),
      opt("landingPage", "Current landing page", "url"),
      opt("otherLinks", "Other links", "textarea"),
      opt("gstin", "GSTIN (if registered)", "text", { help: "We add it to your invoices. Leave it empty if you aren't registered for GST." }),
      opt("legalName", "Legal name on the GST registration"),
    ],
  },
  {
    key: "domain",
    title: "Your domain",
    description: "The web address your pages will live on, for example yourname.com.",
    fields: [
      t("domainName", "Domain name", { placeholder: "yourname.com" }),
      opt("registrarUrl", "Where you bought it (GoDaddy, Hostinger, Namecheap...)", "url"),
      {
        key: "access",
        label: "How should we connect it?",
        kind: "select",
        counted: true,
        defaultValue: "dns",
        options: [
          { value: "dns", label: "Send me the DNS records and I'll add them" },
          { value: "login", label: "I'll share my registrar login" },
        ],
      },
      { key: "loginId", label: "Registrar login (email or user ID)", kind: "secret", secret: "domain_login", counted: true, showIf: { field: "access", equals: ["login"] } },
      { key: "password", label: "Registrar password", kind: "secret", secret: "domain_password", password: true, counted: true, showIf: { field: "access", equals: ["login"] } },
    ],
  },
  {
    key: "payment",
    title: "Payment gateway",
    description: "So buyers can pay on your pages. Share your Razorpay keys, or your gateway login instead. Both are encrypted; nobody, including you, can read them back here.",
    fields: [
      {
        key: "provider",
        label: "Gateway",
        kind: "select",
        counted: true,
        options: [
          { value: "razorpay", label: "Razorpay" },
          { value: "instamojo", label: "Instamojo" },
          { value: "cashfree", label: "Cashfree" },
        ],
      },
      opt("keyId", "Key ID", "text", { placeholder: "rzp_live_...", showIf: { field: "provider", equals: ["razorpay"] } }),
      { key: "keySecret", label: "Key secret", kind: "gateway_secret", showIf: { field: "provider", equals: ["razorpay"] } },
      { key: "loginId", label: "Gateway login (or instead of the keys)", kind: "secret", secret: "gateway_login" },
      { key: "password", label: "Gateway password", kind: "secret", secret: "gateway_password", password: true },
    ],
  },
  {
    key: "meta",
    title: "Meta (Facebook and Instagram) access",
    description: "Add us as a partner on your Meta Business account so we can set up and run your ads.",
    fields: [
      { key: "partnerAccess", label: "I've added you as a partner with full control of my Page, Instagram, ad account and dataset", kind: "checkbox", counted: true },
      opt("businessName", "Meta Business account name"),
      opt("notes", "Anything we should know (no ad account yet, someone else manages it...)", "textarea"),
    ],
  },
  {
    key: "audience",
    title: "A. Who you help",
    fields: [
      long("whoYouHelp", "1. Who do you help, and with what?", { placeholder: "e.g. I help working women in their 30s lose 8–10 kg without crash diets, so they feel confident again." }),
      long("realClients", "2. Tell us about 2 or 3 real clients you've helped", { placeholder: "e.g. Priya, 34, a bank manager: 82 kg and always tired. In 12 weeks she lost 9 kg, now runs 5 km and cooks for her family the same way.", help: "Who they were, where they started and what changed." }),
      long("pointA", "3a. Point A: where are your clients when they come to you?", { placeholder: "e.g. Overweight, tried 3–4 diets that didn't last, no time to cook separately, low energy by evening." }),
      long("pointB", "3b. Point B: where are they when you're done?", { placeholder: "e.g. 8–10 kg lighter, eats normal home food, works out 3 times a week and knows how to keep the weight off." }),
    ],
  },
  {
    key: "method",
    title: "B. How you get them there",
    fields: [
      {
        key: "pillars",
        label: "4. Your pillar map: the main steps from Point A to Point B",
        kind: "table",
        counted: true,
        maxRows: 12,
        columns: [
          { key: "pillar", label: "Pillar" },
          { key: "outcome", label: "Outcome" },
          { key: "time", label: "Time it takes" },
          { key: "alone", label: "Alone or with help?" },
          { key: "prereqs", label: "Prerequisites" },
          { key: "tools", label: "Tools and costs" },
        ],
        // Four rows show from the start, each with an example (docs/ONBOARDING-REVAMP.md §3).
        examples: [
          { pillar: "e.g. Reset your plate", outcome: "Eats 3 balanced home meals a day", time: "2 weeks", alone: "With help", prereqs: "None", tools: "Meal plan sheet (free)" },
          { pillar: "e.g. Move daily", outcome: "Walks 7,000 steps and trains 3×/week", time: "3 weeks", alone: "Alone", prereqs: "Pillar 1", tools: "Step counter app (free)" },
          { pillar: "e.g. Beat cravings", outcome: "No late-night snacking", time: "2 weeks", alone: "With help", prereqs: "Pillar 1", tools: "Craving journal" },
          { pillar: "e.g. Keep it off", outcome: "Holds the weight for 3 months", time: "4 weeks", alone: "Alone", prereqs: "Pillars 1–3", tools: "Monthly check-in call" },
        ],
      },
      long("fastestWins", "5. What are the fastest wins you can give a new client?", { placeholder: "e.g. A 7-day meal plan from the food they already cook; a 15-minute morning routine; dropping 1–2 kg in the first two weeks." }),
      long("biggestStruggle", "6. What do your clients struggle with most?", { placeholder: "e.g. Staying consistent on weekends and at family functions; cravings at night." }),
      long("existingTools", "7. Tools, templates or worksheets you already use with clients", { placeholder: "e.g. A habit tracker sheet, a grocery list template, a WhatsApp group for daily check-ins." }),
    ],
  },
  {
    key: "positioning",
    title: "C. What makes you different",
    fields: [
      long("differentiation", "8. What do you do differently from others in your space?", { placeholder: "e.g. No separate diet food: everything works with Indian home cooking. Weekly 1:1 check-ins instead of a PDF plan." }),
      long("competitors", "9. Who are your competitors? Names, links and what they charge", { placeholder: "e.g. FitCoach Ananya (instagram.com/...) charges ₹14,999 for 3 months; Diet Plans Co. sells ₹999 PDFs." }),
    ],
  },
  {
    key: "offer",
    title: "D. Your offer and proof",
    fields: [
      {
        key: "hasPaidProgramme",
        label: "Do you already sell a paid programme?",
        kind: "select",
        counted: true,
        defaultValue: "yes",
        options: [
          { value: "yes", label: "Yes" },
          { value: "no", label: "Not yet" },
        ],
      },
      t("programmePrice", "10a. Main programme: price", { placeholder: "e.g. ₹24,999 for 12 weeks", showIf: { field: "hasPaidProgramme", equals: ["yes"] } }),
      t("programmeFormat", "10b. Format (live, recorded, 1:1, group...) and length", { placeholder: "e.g. Group coaching: weekly live call + recorded lessons, 12 weeks", showIf: { field: "hasPaidProgramme", equals: ["yes"] } }),
      long("programmeModules", "10c. Modules", { placeholder: "e.g. 1. Reset your plate  2. Move daily  3. Beat cravings  4. Eat out without guilt  5. Keep it off", showIf: { field: "hasPaidProgramme", equals: ["yes"] } }),
      long("programmeInclusions", "10d. What's included (calls, community, bonuses...)", { placeholder: "e.g. 12 live calls, WhatsApp support, meal plans, 2 bonus workshops", showIf: { field: "hasPaidProgramme", equals: ["yes"] } }),
      long("programmeGuarantee", "10e. Guarantee", { placeholder: "e.g. Lose at least 4 kg in 12 weeks or we coach you free until you do", showIf: { field: "hasPaidProgramme", equals: ["yes"] } }),
      long("programmeBuyers", "10f. How many people have bought it so far?", { placeholder: "e.g. About 120 people since 2023", showIf: { field: "hasPaidProgramme", equals: ["yes"] } }),
      long("programmeHowSold", "10g. How do you sell it today (calls, webinar, DMs...)?", { placeholder: "e.g. Free webinar every Sunday, then a call with my team", showIf: { field: "hasPaidProgramme", equals: ["yes"] } }),
      long("existingOffers", "11. Other offers you sell, and any funnel assets (webinar or VSL recordings, decks, sales-call recordings)", { placeholder: "e.g. ₹499 7-day challenge, ₹2,999 recorded course. Webinar recording: drive.google.com/..." }),
      long("testimonials", "12. Testimonials and case studies", { placeholder: "e.g. instagram.com/p/... (Priya, –9 kg), YouTube video of Rahul's story, or paste a client's message here", help: "Links, or paste them here. You can also upload them below." }),
      long("story", "13a. Your story: how you got here", { placeholder: "e.g. I was 92 kg after my second baby. Diets failed, so I studied nutrition, lost 25 kg with home food and started helping friends." }),
      long("credentials", "13b. Credentials, results and media mentions", { placeholder: "e.g. Certified nutritionist (INFS), 600+ clients, featured in Times of India 2024" }),
      t("capacity", "13c. Your limits: hours per week you can give clients", { placeholder: "e.g. 10 hours a week" }),
    ],
  },
  {
    key: "starting",
    title: "E. If you don't have a paid programme yet",
    showIf: { section: "offer", field: "hasPaidProgramme", equals: ["no"] },
    fields: [
      long("passion", "14a. Passion: what could you talk about for hours?", { placeholder: "e.g. Food, cooking healthy versions of family recipes" }),
      long("problem", "14b. Problem: what problem do people bring to you?", { placeholder: "e.g. Friends ask me how I lost weight after pregnancy" }),
      long("proficiency", "14c. Proficiency: what are you trained or experienced in?", { placeholder: "e.g. Diploma in nutrition, 5 years as a gym trainer" }),
      long("proprietary", "14d. Proprietary: a method, framework or approach that's yours", { placeholder: "e.g. My '3-plate' method: one plate for the family, adjusted for you" }),
      long("withAClient", "15. What do you do with a client, step by step?", { placeholder: "e.g. 1. Check what they eat now  2. Swap 3 meals  3. Add walks  4. Weekly check-in" }),
      long("progressMarkers", "16. How do you and the client know they're making progress?", { placeholder: "e.g. Weight and waist every Sunday, energy score, photos every 4 weeks" }),
      long("whereStuck", "17. Where do clients usually get stuck?", { placeholder: "e.g. Week 3, when the first quick results slow down" }),
      long("charged", "18. What have you charged so far (even informally)?", { placeholder: "e.g. ₹3,000 a month to 6 friends-of-friends" }),
    ],
  },
];

export const INTAKE_SECTION_KEYS = INTAKE_SECTIONS.map((s) => s.key);

export type IntakeAnswers = Record<string, Record<string, unknown>>;

const fieldSchema = (f: IntakeField): z.ZodTypeAny | null => {
  switch (f.kind) {
    case "text":
    case "tel":
      return z.string().trim().max(500);
    case "email":
      return z.string().trim().max(320).refine((v) => v === "" || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), "Enter a valid email");
    case "url":
      return z.string().trim().max(1000);
    case "textarea":
      return z.string().trim().max(8000);
    case "select":
      return z.enum(["", ...f.options.map((o) => o.value)] as [string, ...string[]]);
    case "multiselect":
      return z.array(z.enum(f.options.map((o) => o.value) as [string, ...string[]])).max(f.options.length).transform((v) => [...new Set(v)]);
    case "checkbox":
      return z.boolean();
    case "table": {
      const row = z.object(Object.fromEntries(f.columns.map((c) => [c.key, z.string().trim().max(1000).default("")])));
      return z.array(row).max(f.maxRows).transform((rows) => rows.filter((r) => Object.values(r).some((v) => v !== "")));
    }
    default:
      return null; // logins and the gateway secret are never stored with the answers
  }
};

/** Checks one section's answers: known fields only, each the right type and length. Logins are dropped. */
export function parseIntakeSection(sectionKey: string, values: unknown, sections: readonly IntakeSection[] = INTAKE_SECTIONS): Record<string, unknown> {
  const section = sections.find((s) => s.key === sectionKey);
  if (!section) throw new Error(`Unknown intake section: ${sectionKey}`);
  const shape: Record<string, z.ZodTypeAny> = {};
  for (const f of section.fields) {
    const s = fieldSchema(f);
    if (s) shape[f.key] = s.optional();
  }
  const parsed = z.object(shape).strip().parse(values ?? {});
  return Object.fromEntries(Object.entries(parsed).filter(([, v]) => v !== undefined));
}

const filledValue = (v: unknown) => (typeof v === "string" ? v.trim() !== "" : typeof v === "boolean" ? v : Array.isArray(v) ? v.length > 0 : v != null);

const valueOf = (answers: IntakeAnswers, section: IntakeSection, field: IntakeField) => {
  const v = answers[section.key]?.[field.key];
  return v === undefined && field.kind === "select" ? field.defaultValue : v;
};

/**
 * Whether a section applies to these answers (Section E only without a paid programme). The question it depends on is
 * looked up in the account's form, or in the built-in one when the agency left that section out (its default applies).
 */
export function sectionShown(section: IntakeSection, answers: IntakeAnswers, sections: readonly IntakeSection[] = INTAKE_SECTIONS): boolean {
  if (!section.showIf) return true;
  const find = (list: readonly IntakeSection[]) => {
    const sec = list.find((s) => s.key === section.showIf!.section);
    const field = sec?.fields.find((f) => f.key === section.showIf!.field);
    return sec && field ? { sec, field } : null;
  };
  const found = find(sections) ?? find(INTAKE_SECTIONS);
  const other = found?.sec;
  const field = found?.field;
  const v = other && field ? valueOf(answers, other, field) : undefined;
  return section.showIf.equals.includes(String(v ?? ""));
}

/** Whether a question applies (e.g. the registrar login only when they chose to share it). */
export function fieldShown(section: IntakeSection, field: IntakeField, answers: IntakeAnswers, depth = 0): boolean {
  if (!field.showIf) return true;
  const other = section.fields.find((f) => f.key === field.showIf!.field);
  // A question that depends on a hidden one is hidden too (the agency's conditions can chain; the depth stops a loop).
  if (other && other !== field && depth < 10 && !fieldShown(section, other, answers, depth + 1)) return false;
  const v = other ? valueOf(answers, section, other) : undefined;
  // Several choices: shown when any chosen value matches. A tick box is "true" when ticked.
  if (Array.isArray(v)) return v.some((x) => field.showIf!.equals.includes(String(x)));
  return field.showIf.equals.includes(String(v ?? ""));
}

export type SectionProgress = { key: string; title: string; answered: number; total: number; complete: boolean };

/**
 * Whether the payment gateway is covered: Razorpay connected or its Key Secret sent with the Key ID, or the gateway
 * login and password shared (any gateway).
 */
export function gatewayShared(answers: IntakeAnswers, saved: readonly IntakeSecretKind[]): boolean {
  const payment = answers.payment ?? {};
  const keyId = typeof payment.keyId === "string" && payment.keyId.trim() !== "";
  return payment.gatewayStatus === "connected" || (keyId && (payment.gatewayStatus === "sent" || saved.includes("gateway_key_secret"))) || (saved.includes("gateway_login") && saved.includes("gateway_password"));
}

/** A table's rows with something typed in (empty rows the form added don't count, and aren't shown). */
const tableRows = (v: unknown) => (Array.isArray(v) ? (v as Record<string, string>[]).filter((r) => r && Object.values(r).some((x) => typeof x === "string" && x.trim())) : []);

const fieldFilled = (answers: IntakeAnswers, section: IntakeSection, field: IntakeField, saved: readonly IntakeSecretKind[]) =>
  field.kind === "secret" ? saved.includes(field.secret) : field.kind === "table" ? tableRows(valueOf(answers, section, field)).length > 0 : filledValue(valueOf(answers, section, field));

/**
 * How much of each section that applies is answered, and the overall percent. Logins count once saved (`saved`).
 * The payment section counts two things: the gateway chosen, and the keys or the login shared (gatewayShared).
 */
export function intakeProgress(answers: IntakeAnswers, saved: readonly IntakeSecretKind[] = [], form: readonly IntakeSection[] = INTAKE_SECTIONS): { percent: number; sections: SectionProgress[] } {
  const sections: SectionProgress[] = [];
  let answered = 0;
  let total = 0;
  for (const s of form) {
    if (!sectionShown(s, answers, form)) continue;
    const counted = s.fields.filter((f) => f.counted && fieldShown(s, f, answers));
    let done = counted.filter((f) => fieldFilled(answers, s, f, saved)).length;
    const gateway = s.key === "payment" ? s.fields.find((f) => f.kind === "gateway_secret") : undefined;
    if (gateway) {
      counted.push(gateway);
      if (gatewayShared(answers, saved)) done += 1;
    }
    sections.push({ key: s.key, title: s.title, answered: done, total: counted.length, complete: done === counted.length });
    answered += done;
    total += counted.length;
  }
  return { percent: total ? Math.round((answered / total) * 100) : 0, sections };
}

/** The onboarding template's client steps the intake covers; they tick themselves once their part is filled in. */
export const INTAKE_STEP_KEYS = ["fill_worksheet", "domain_access", "payment_gateway", "meta_access", "upload_logo", "upload_images", "upload_testimonials"] as const;

/**
 * Files the client adds from the onboarding form. They go into the media library's folders, tagged "onboarding" and
 * with the kind, and tick their step on the first upload. Testimonials can also be MP4 / MOV videos.
 */
export const INTAKE_UPLOADS = {
  logo: { folder: "brand", step: "upload_logo", title: "Your logo", hint: "The best-quality file you have. A PNG with a transparent background is ideal; SVG, AI, EPS, PSD and PDF work too.", kinds: ["image", "design", "document"] as FileKind[] },
  photo: { folder: "coach_images", step: "upload_images", title: "Photos of you", hint: "For the \"About\" and \"Meet the founder\" parts of your pages. A mix of professional and natural shots works well. iPhone photos work as they are.", kinds: ["image"] as FileKind[] },
  testimonial: { folder: "testimonials", step: "upload_testimonials", title: "Testimonials and case studies", hint: "Screenshots of messages and reviews, before-and-after results, or videos, up to 20 GB each.", kinds: ["image", "video", "audio", "document"] as FileKind[] },
} as const;
/** The accept attribute of an onboarding upload. */
export const intakeUploadAccept = (kind: IntakeUploadKind) => {
  const { kinds } = INTAKE_UPLOADS[kind];
  return [...(kinds.includes("image") ? ["image/*"] : []), ...(kinds.includes("video") ? ["video/*"] : []), extensionsOf(kinds)].join(",");
};
export type IntakeUploadKind = keyof typeof INTAKE_UPLOADS;
export const INTAKE_UPLOAD_KINDS = Object.keys(INTAKE_UPLOADS) as IntakeUploadKind[];
/**
 * A logo, photo or testimonial for onboarding: added from the onboarding form ("form"), or put straight into the
 * Library by the team ("library": a file of the kind's category, or in its Logos / Coach Images / Testimonials / Case
 * Studies folder or a folder inside it). Both count for the step. `url` is null for private documents (PDF, Office).
 */
export type IntakeUpload = { id: string; kind: IntakeUploadKind; name: string; url: string | null; mime: string; sizeBytes: number; createdAt: string; source?: "form" | "library" };

/**
 * The Library side of each onboarding file kind: the media categories (media_assets.folder) that are that kind, and
 * the Library folders, by template key or by name, that hold it. The agency's own template maps a folder to its
 * categories (`files`), which counts too.
 */
export const INTAKE_UPLOAD_LIBRARY: Record<IntakeUploadKind, { categories: readonly string[]; folderKeys: readonly string[] }> = {
  logo: { categories: ["brand"], folderKeys: ["logos", "logo"] },
  photo: { categories: ["coach_images"], folderKeys: ["coach_images", "coach_image", "coach_photos"] },
  testimonial: { categories: ["testimonials", "case_studies"], folderKeys: ["testimonials", "testimonial", "case_studies", "case_study"] },
};
/** Every media category that is one of the onboarding file kinds. */
export const INTAKE_UPLOAD_CATEGORIES = [...new Set(Object.values(INTAKE_UPLOAD_LIBRARY).flatMap((l) => l.categories))];

/** "02 Logos" → "logos", "Coach Images" → "coach_images" (a folder's name as a template key, like templateKey). */
const folderNameKey = (name: string) =>
  name
    .toLowerCase()
    .replace(/^[0-9]+\s+/, "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");

/** The onboarding file kind a Library folder itself stands for (not its parents), or null. */
export function intakeFolderKind(folder: { name: string; systemKey: string | null; category?: string | null }): IntakeUploadKind | null {
  const key = folder.systemKey?.split("/").pop() ?? null;
  const byName = folderNameKey(folder.name);
  for (const kind of INTAKE_UPLOAD_KINDS) {
    const lib = INTAKE_UPLOAD_LIBRARY[kind];
    if (folder.category && lib.categories.includes(folder.category)) return kind;
    if ((key && lib.folderKeys.includes(key)) || lib.folderKeys.includes(byName)) return kind;
  }
  return null;
}

/**
 * Every Library folder that holds onboarding files, with its kind: the asset folders themselves and every folder
 * inside them (the nearest asset folder above wins), so a file in "Logos/Old" still counts as a logo.
 */
export function intakeAssetFolders(folders: readonly { id: string; parentId: string | null; name: string; systemKey: string | null; category?: string | null }[]): Map<string, IntakeUploadKind> {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const out = new Map<string, IntakeUploadKind>();
  for (const f of folders) {
    let cur: (typeof folders)[number] | undefined = f;
    for (let depth = 0; cur && depth < 50; depth++) {
      const kind = intakeFolderKind(cur);
      if (kind) {
        out.set(f.id, kind);
        break;
      }
      cur = cur.parentId ? byId.get(cur.parentId) : undefined;
    }
  }
  return out;
}

/**
 * Which onboarding file a Library file is, if any: one added from the onboarding form by its tag, else by the folder
 * it sits in (an asset folder or one inside it), else by its category. Generated images and the form's own file
 * questions never count.
 */
export function intakeUploadKindOf(file: { tags: readonly string[]; category: string; folderId: string | null; generated?: boolean }, assetFolders: ReadonlyMap<string, IntakeUploadKind>): { kind: IntakeUploadKind; source: "form" | "library" } | null {
  if (file.tags.includes("onboarding")) {
    const tagged = INTAKE_UPLOAD_KINDS.find((k) => file.tags.includes(k));
    if (tagged) return { kind: tagged, source: "form" };
    if (file.tags.includes("question")) return null;
  }
  if (file.generated) return null;
  const inFolder = file.folderId ? assetFolders.get(file.folderId) : undefined;
  if (inFolder) return { kind: inFolder, source: "library" };
  const byCategory = INTAKE_UPLOAD_KINDS.find((k) => INTAKE_UPLOAD_LIBRARY[k].categories.includes(file.category));
  return byCategory ? { kind: byCategory, source: "library" } : null;
}
/** A file the client added to one of the agency's own file questions (Library tags "onboarding", "question", "q:<section>.<question>"). */
export type IntakeQuestionFile = { id: string; section: string; field: string; name: string; url: string | null; mime: string; sizeBytes: number; createdAt: string };
/** The Library tag of a file question's files. */
export const intakeQuestionTag = (section: string, field: string) => `q:${section}.${field}`;
/**
 * The answers with each file question's files filled in (a list of { id, name }), so completion, conditions and the
 * team's view treat a file question like any other. Files are never saved with the answers themselves.
 */
export function withQuestionFiles(answers: IntakeAnswers, files: readonly Pick<IntakeQuestionFile, "id" | "section" | "field" | "name">[]): IntakeAnswers {
  if (!files.length) return answers;
  const out: IntakeAnswers = { ...answers };
  for (const f of files) {
    const sec = (out[f.section] = out[f.section] === answers[f.section] ? { ...(answers[f.section] ?? {}) } : out[f.section]!);
    const list = Array.isArray(sec[f.field]) ? (sec[f.field] as unknown[]) : [];
    sec[f.field] = [...list, { id: f.id, name: f.name }];
  }
  return out;
}
export const isIntakeUploadKind = (v: unknown): v is IntakeUploadKind => typeof v === "string" && v in INTAKE_UPLOADS;
export type IntakeStepKey = (typeof INTAKE_STEP_KEYS)[number];

/** The access sections: each has its own onboarding step; every other section is part of "fill in the worksheet". */
export const ACCESS_SECTIONS = ["domain", "payment", "meta"] as const;
const isAccessSection = (key: string) => (ACCESS_SECTIONS as readonly string[]).includes(key);

/**
 * Which of the client's onboarding steps the intake covers so far.
 * - fill_worksheet: every question section that applies is complete, or the client pressed Submit.
 * - domain_access: the domain section is complete and, when they chose to share a login, both parts are saved.
 * - payment_gateway: Razorpay connected or the Key Secret sent with the Key ID, or the gateway login and password saved.
 * - meta_access: they confirmed partner access.
 * - upload_logo / upload_images / upload_testimonials: at least one file of that kind, added from the form or put
 *   straight into the Library's matching folder (listIntakeUploads finds both).
 */
export function intakeStepsDone(answers: IntakeAnswers, saved: IntakeSecretKind[], submitted: boolean, uploaded: readonly IntakeUploadKind[] = [], form: readonly IntakeSection[] = INTAKE_SECTIONS): IntakeStepKey[] {
  const progress = intakeProgress(answers, saved, form);
  const complete = (key: string) => progress.sections.find((s) => s.key === key)?.complete ?? false;
  const done: IntakeStepKey[] = [];
  if (submitted || progress.sections.filter((s) => !isAccessSection(s.key)).every((s) => s.complete)) done.push("fill_worksheet");
  // With the login route the registrar login and password are counted questions, so "complete" includes them.
  if (complete("domain")) done.push("domain_access");
  if (gatewayShared(answers, saved)) done.push("payment_gateway");
  if (answers.meta?.partnerAccess === true) done.push("meta_access");
  for (const kind of new Set(uploaded)) done.push(INTAKE_UPLOADS[kind].step);
  return done;
}

// ── The team's view (Intake tab, MCP) ─────────────────────────────────────────────────────

/** One answered question, ready to show: text, or rows for the pillar map. Logins are never part of it. */
export type IntakeAnswerItem = { key: string; label: string; value: string } | { key: string; label: string; rows: Record<string, string>[]; columns: IntakeColumn[] };
export type IntakeSectionView = { key: string; title: string; answered: number; total: number; complete: boolean; items: IntakeAnswerItem[] };

/** The answered questions of every section that applies, in form order, with labels (select values become their labels). */
export function intakeAnswersView(answers: IntakeAnswers, saved: readonly IntakeSecretKind[] = [], form: readonly IntakeSection[] = INTAKE_SECTIONS): IntakeSectionView[] {
  const progress = intakeProgress(answers, saved, form);
  const out: IntakeSectionView[] = [];
  for (const s of form) {
    if (!sectionShown(s, answers, form)) continue;
    const p = progress.sections.find((x) => x.key === s.key);
    const items: IntakeAnswerItem[] = [];
    for (const f of s.fields) {
      if (!fieldShown(s, f, answers) || f.kind === "secret" || f.kind === "gateway_secret") continue;
      // The same value the progress counts (a choice question's default included), so "1/13" always shows that one.
      const v = valueOf(answers, s, f);
      if (f.kind === "file") {
        const files = Array.isArray(v) ? (v as unknown[]).filter((x): x is { name: string } => !!x && typeof (x as { name?: unknown }).name === "string") : [];
        if (files.length) items.push({ key: f.key, label: f.label, value: files.map((x) => x.name).join(", ") });
        continue;
      }
      if (f.kind === "table") {
        const rows = tableRows(v);
        if (rows.length) items.push({ key: f.key, label: f.label, rows, columns: f.columns });
        continue;
      }
      let value = "";
      if (f.kind === "checkbox") value = v === true ? "Yes" : "";
      // A choice no longer in the agency's options still shows (as it was saved), like the progress counts it.
      else if (f.kind === "select") value = f.options.find((o) => o.value === v)?.label ?? (typeof v === "string" ? v.trim() : "");
      else if (f.kind === "multiselect") value = Array.isArray(v) ? v.map((x) => f.options.find((o) => o.value === x)?.label ?? String(x)).filter(Boolean).join(", ") : "";
      else if (typeof v === "string") value = v.trim();
      else if (typeof v === "number" || (typeof v === "boolean" && v)) value = String(v === true ? "Yes" : v);
      if (value) items.push({ key: f.key, label: f.label, value });
    }
    out.push({ key: s.key, title: s.title, answered: p?.answered ?? 0, total: p?.total ?? 0, complete: p?.complete ?? true, items });
  }
  return out;
}

/** The CAM inputs fields the intake can fill in. */
export const INTAKE_CAM_FIELDS = ["coachName", "originStory", "credentials", "guarantee", "buyerNotes", "logoUrl", "coachPhotoUrls"] as const;
export type IntakeCamField = (typeof INTAKE_CAM_FIELDS)[number];
export type IntakeCamPatch = Partial<{ coachName: string; originStory: string; credentials: string; guarantee: string; buyerNotes: string; logoUrl: string; coachPhotoUrls: string[] }>;

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/**
 * What the intake would put into the CAM inputs (the generators' facts): the founder's name, story and credentials,
 * the guarantee, notes about the buyers, and the uploaded logo and photos (images only). Only facts the client gave.
 */
export function intakeCamValues(answers: IntakeAnswers, uploads: readonly Pick<IntakeUpload, "kind" | "url" | "mime">[]): IntakeCamPatch {
  const a = (section: string, key: string) => str(answers[section]?.[key]);
  const notes = [
    ["Who they help", a("audience", "whoYouHelp")],
    ["Real clients", a("audience", "realClients")],
    ["Point A", a("audience", "pointA")],
    ["Point B", a("audience", "pointB")],
    ["Fastest wins", a("method", "fastestWins")],
    ["Biggest struggle", a("method", "biggestStruggle")],
    ["What's different", a("positioning", "differentiation")],
    ["Competitors", a("positioning", "competitors")],
  ]
    .filter(([, v]) => v)
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n\n")
    .slice(0, 5000);
  const images = (kind: IntakeUploadKind) => uploads.flatMap((u) => (u.kind === kind && u.mime.startsWith("image/") && u.url ? [u.url] : []));
  const out: IntakeCamPatch = {
    coachName: `${a("contact", "firstName")} ${a("contact", "lastName")}`.trim().slice(0, 120),
    originStory: a("offer", "story").slice(0, 5000),
    credentials: a("offer", "credentials").slice(0, 3000),
    guarantee: answers.offer?.hasPaidProgramme === "no" ? "" : a("offer", "programmeGuarantee").slice(0, 2000),
    buyerNotes: notes,
    logoUrl: images("logo")[0] ?? "",
    coachPhotoUrls: images("photo").slice(0, 10),
  };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => (Array.isArray(v) ? v.length : v))) as IntakeCamPatch;
}

/** Fills only the CAM inputs that are still empty; says which were filled and which were kept as they were. */
export function intakeCamPatch(values: IntakeCamPatch, current: Partial<Record<IntakeCamField, string | string[]>>): { patch: IntakeCamPatch; filled: IntakeCamField[]; kept: IntakeCamField[] } {
  const patch: IntakeCamPatch = {};
  const filled: IntakeCamField[] = [];
  const kept: IntakeCamField[] = [];
  for (const key of INTAKE_CAM_FIELDS) {
    const v = values[key];
    if (v === undefined) continue;
    const cur = current[key];
    if (Array.isArray(cur) ? cur.length : typeof cur === "string" && cur.trim()) kept.push(key);
    else {
      (patch as Record<string, unknown>)[key] = v;
      filled.push(key);
    }
  }
  return { patch, filled, kept };
}
