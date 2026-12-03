import { z } from "zod";

/**
 * Pages are a list of typed sections that our components render (no drag-and-drop canvas).
 * The same schema is what an AI model fills in, what the editor changes, and what visitors see.
 * Every field is required (nullable when optional) so it works with strict structured outputs
 * from Claude, OpenAI and Grok alike. Browser-safe: no server imports.
 */

/** Longest custom code section (characters). */
export const CODE_SECTION_MAX = 100_000;

export const ICONS = [
  "check", "star", "zap", "shield", "heart", "clock", "phone", "map-pin",
  "users", "sparkles", "trophy", "calendar", "smile", "award", "leaf", "rocket",
] as const;

const icon = z.enum(ICONS).describe("Icon shown above the item");
const href = z.string().describe('Link: a full https:// URL, "#section", "tel:+91…", "mailto:…" or "" for none');
const imageUrl = z.string().nullable().describe("https:// image URL, or null for none (never invent URLs)");

export const heroSection = z.object({
  type: z.literal("hero"),
  eyebrow: z.string().nullable().describe("Short line above the heading"),
  heading: z.string(),
  subheading: z.string(),
  ctaLabel: z.string(),
  ctaHref: href,
  secondaryCtaLabel: z.string().nullable(),
  secondaryCtaHref: href.nullable(),
  imageUrl,
  align: z.enum(["left", "center"]),
});

export const featuresSection = z.object({
  type: z.literal("features"),
  heading: z.string(),
  subheading: z.string().nullable(),
  items: z.array(z.object({ icon, title: z.string(), description: z.string() })).describe("3 to 6 items"),
});

export const statsSection = z.object({
  type: z.literal("stats"),
  heading: z.string().nullable(),
  items: z.array(z.object({ value: z.string().describe('e.g. "1,200+"'), label: z.string() })).describe("2 to 4 items"),
});

export const testimonialsSection = z.object({
  type: z.literal("testimonials"),
  heading: z.string(),
  items: z
    .array(z.object({ quote: z.string(), name: z.string(), role: z.string().nullable() }))
    .describe("2 to 3 items; only real testimonials the user gave you, otherwise clearly marked placeholders"),
});

export const pricingSection = z.object({
  type: z.literal("pricing"),
  heading: z.string(),
  subheading: z.string().nullable(),
  plans: z
    .array(
      z.object({
        name: z.string(),
        price: z.string().describe('e.g. "₹4,999"'),
        period: z.string().nullable().describe('e.g. "per month"'),
        features: z.array(z.string()),
        ctaLabel: z.string(),
        ctaHref: href,
        highlighted: z.boolean(),
      }),
    )
    .describe("1 to 3 plans"),
});

export const faqSection = z.object({
  type: z.literal("faq"),
  heading: z.string(),
  items: z.array(z.object({ question: z.string(), answer: z.string() })).describe("3 to 8 items"),
});

export const textSection = z.object({
  type: z.literal("text"),
  heading: z.string().nullable(),
  body: z.string().describe("Plain text; separate paragraphs with a blank line"),
});

export const imageSection = z.object({
  type: z.literal("image"),
  imageUrl,
  alt: z.string(),
  caption: z.string().nullable(),
});

export const ctaSection = z.object({
  type: z.literal("cta"),
  heading: z.string(),
  subheading: z.string().nullable(),
  ctaLabel: z.string(),
  ctaHref: href,
});

export const formSection = z.object({
  type: z.literal("form"),
  heading: z.string().nullable(),
  subheading: z.string().nullable(),
  formId: z.string().nullable().describe("Id of one of the business's forms (from the list you're given), or null if none fits"),
});

export const bookingSection = z.object({
  type: z.literal("booking"),
  heading: z.string().nullable(),
  subheading: z.string().nullable(),
  calendarId: z.string().nullable().describe("Id of one of the business's booking calendars (from the list you're given), or null"),
});

export const videoSection = z.object({
  type: z.literal("video"),
  heading: z.string().nullable(),
  subheading: z.string().nullable(),
  videoUrl: z.string().describe('YouTube (unlisted is fine), Vimeo or Loom link, or "" if the user gave none (never invent links)'),
  ctaLabel: z.string().nullable().describe("Button under the video, or null for none"),
  ctaHref: href,
  ctaDelaySeconds: z.number().int().describe("Show the button only after this many seconds of the video (0 = straight away)"),
});

export const countdownSection = z.object({
  type: z.literal("countdown"),
  heading: z.string().nullable(),
  endsAt: z.string().describe('When it ends: an ISO date-time like "2026-03-14T19:00:00+05:30", or "" if unknown'),
  expiredText: z.string().describe("Shown once the time has passed"),
  ctaLabel: z.string().nullable(),
  ctaHref: href,
});

/**
 * Custom code (docs/CUSTOM-PAGES.md): the account's own HTML, CSS and JavaScript, shown in a sandboxed frame (its own
 * opaque origin: no access to the page, the visitor's session or cookies). The forms script runs inside, so custom
 * forms (data-asr-form) and pop-up buttons (data-asr-popup) work, with the page's tracking.
 */
export const codeSection = z.object({
  type: z.literal("code"),
  html: z.string().max(CODE_SECTION_MAX).describe("Custom HTML with CSS and JavaScript. Only when the user gives you code; otherwise never use this section"),
});

export const SECTION_SCHEMAS = [
  heroSection,
  featuresSection,
  statsSection,
  testimonialsSection,
  pricingSection,
  faqSection,
  textSection,
  imageSection,
  ctaSection,
  formSection,
  bookingSection,
  videoSection,
  countdownSection,
  codeSection,
] as const;

export const sectionSchema = z.discriminatedUnion("type", SECTION_SCHEMAS);
/** What AI models fill in: every section but custom code (only people add code). */
const aiSectionUnion = z.discriminatedUnion("type", SECTION_SCHEMAS.filter((x) => x !== codeSection) as unknown as [typeof heroSection, ...(typeof heroSection)[]]);
export type Section = z.infer<typeof sectionSchema>;
export type SectionType = Section["type"];
export const SECTION_TYPES = SECTION_SCHEMAS.map((s) => s.shape.type.value) as SectionType[];

export const SECTION_LABELS: Record<SectionType, string> = {
  hero: "Hero",
  features: "Features",
  stats: "Numbers",
  testimonials: "Testimonials",
  pricing: "Pricing",
  faq: "FAQ",
  text: "Text",
  image: "Image",
  cta: "Call to action",
  form: "Form",
  booking: "Booking calendar",
  video: "Video",
  countdown: "Countdown",
  code: "Custom code",
};

export const themeSchema = z.object({
  primaryColor: z.string().describe("Brand colour as #rrggbb"),
  style: z.enum(["light", "dark"]),
  font: z.enum(["sans", "serif"]),
});

const seoSchema = z.object({ title: z.string(), description: z.string() });

/** What an AI model returns for a whole page. */
export const aiPageSchema = z.object({
  title: z.string().describe("Internal page name"),
  theme: themeSchema,
  seo: seoSchema,
  sections: z.array(aiSectionUnion).describe("4 to 9 sections, usually starting with a hero and ending with a call to action"),
});
export type AiPage = z.infer<typeof aiPageSchema>;

/** What an AI model returns when rewriting or adding one section. */
export const aiSectionSchema = z.object({ section: aiSectionUnion });

/**
 * "Track click as Meta event" on a section's buttons: button key ("ctaLabel", "secondaryCtaLabel",
 * "plans.0.ctaLabel") → event name. A click fires window.asrTracking.event(name), which goes to the
 * Pixel and, through the page's signed token, to the Conversions API with the same event id.
 */
/** A button's click event: the event name, or the name with a value and currency (e.g. AddToCart worth 1999 INR). */
export type ButtonEvent = string | { name: string; value?: number; currency?: string };
export type ButtonEvents = Record<string, ButtonEvent>;
const EVENT_NAME_RE = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
/** The name, value and currency of a stored button event (either form), or null when it isn't valid. */
export function buttonEventOf(v: unknown): { name: string; value?: number; currency?: string } | null {
  if (typeof v === "string") return EVENT_NAME_RE.test(v.trim()) ? { name: v.trim() } : null;
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const name = typeof o.name === "string" ? o.name.trim() : "";
  if (!EVENT_NAME_RE.test(name)) return null;
  const out: { name: string; value?: number; currency?: string } = { name };
  const value = typeof o.value === "number" ? o.value : typeof o.value === "string" && o.value.trim() ? Number(o.value.replace(/[,₹\s]/g, "")) : NaN;
  if (Number.isFinite(value) && value >= 0 && value < 1e9) {
    out.value = Math.round(value * 100) / 100;
    const currency = typeof o.currency === "string" ? o.currency.trim().toUpperCase() : "";
    out.currency = /^[A-Z]{3}$/.test(currency) ? currency : "INR";
  }
  return out;
}
/** Invalid keys or names are dropped (never fail a save); at most 20 per section. A name alone is stored as a plain string. */
export function cleanButtonEvents(raw: unknown): ButtonEvents | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: ButtonEvents = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (Object.keys(out).length >= 20) break;
    if (!/^[A-Za-z0-9_.]{1,40}$/.test(k)) continue;
    const e = buttonEventOf(v);
    if (e) out[k] = e.value === undefined ? e.name : e;
  }
  return Object.keys(out).length ? out : undefined;
}
export const buttonEventsSchema = z.unknown().transform(cleanButtonEvents);

/** A stored section: the same fields plus a stable id for editing (and its buttons' Meta events, if any). */
export type StoredSection = Section & { id: string; events?: ButtonEvents };

/** The link that opens a page's popup form from any button. */
export const POPUP_HREF = "#popup";

/** A page's popup form: buttons linking to "#popup" open it (a dialog on desktop, a bottom sheet on phones). */
export const popupSchema = z.object({
  formId: z.string().max(64).nullable(),
  heading: z.string().max(200).nullable(),
  subheading: z.string().max(500).nullable(),
});
export type PagePopup = z.infer<typeof popupSchema>;

export type PageContent = {
  theme: z.infer<typeof themeSchema>;
  seo: z.infer<typeof seoSchema>;
  sections: StoredSection[];
  popup?: PagePopup | null;
  /** A whole HTML document (a website page, e.g. built by an AI): served as-is in a sandbox, sections unused. */
  html?: string;
  /** Code for this page only (head and end of body), after the site's and the funnel's. Needs funnels.custom_code to change. */
  headCode?: string;
  bodyCode?: string;
};

/** Head or body tracking code (site, funnel or page): at most 20,000 characters. */
export const MAX_TRACKING_CODE = 20_000;
export const trackingCodeSchema = z.string().max(MAX_TRACKING_CODE, "Keep the code under 20,000 characters");

/** Website pages: the largest HTML document a page may hold. */
export const MAX_PAGE_HTML = 400_000;
export const pageHtmlSchema = z.string().trim().min(1, "Add the page's HTML").max(MAX_PAGE_HTML, "The page is too large (400 KB at most)");
export const isHtmlPage = (content: Pick<PageContent, "html">): boolean => typeof content.html === "string";

export const pageContentSchema = z.object({
  theme: themeSchema,
  seo: seoSchema,
  sections: z.array(z.intersection(sectionSchema, z.object({ id: z.string().min(1).max(64), events: buttonEventsSchema.optional() }))).max(40),
  popup: popupSchema.nullable().optional(),
  html: pageHtmlSchema.optional(),
  headCode: trackingCodeSchema.optional(),
  bodyCode: trackingCodeSchema.optional(),
});

export function parsePageContent(value: unknown): PageContent {
  return pageContentSchema.parse(value) as PageContent;
}

export const HEX_COLOR = /^#[0-9a-f]{6}$/i;

/** Only links that can't run script: http(s), mailto, tel, in-page anchors and relative paths. */
export function safeHref(value: string | null | undefined): string | null {
  const v = (value ?? "").trim();
  if (!v) return null;
  if (v.startsWith("#") || (v.startsWith("/") && !v.startsWith("//"))) return v;
  if (/^(mailto:|tel:)/i.test(v)) return v;
  try {
    const u = new URL(v);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

export function safeImageUrl(value: string | null | undefined): string | null {
  const v = (value ?? "").trim();
  if (!v) return null;
  try {
    const u = new URL(v);
    return u.protocol === "https:" ? u.toString() : null;
  } catch {
    return null;
  }
}

/** A blank section of a type, for "add section" without AI. */
export function blankSection(type: SectionType): Section {
  switch (type) {
    case "hero":
      return { type, eyebrow: null, heading: "Your headline", subheading: "Say what you do and who it's for.", ctaLabel: "Get started", ctaHref: "#contact", secondaryCtaLabel: null, secondaryCtaHref: null, imageUrl: null, align: "center" };
    case "features":
      return { type, heading: "Why choose us", subheading: null, items: [
        { icon: "check", title: "Benefit one", description: "Describe it in a sentence." },
        { icon: "star", title: "Benefit two", description: "Describe it in a sentence." },
        { icon: "zap", title: "Benefit three", description: "Describe it in a sentence." },
      ] };
    case "stats":
      return { type, heading: null, items: [{ value: "10+", label: "Years" }, { value: "500+", label: "Clients" }, { value: "4.9★", label: "Rating" }] };
    case "testimonials":
      return { type, heading: "What clients say", items: [{ quote: "Add a real testimonial here.", name: "Client name", role: null }] };
    case "pricing":
      return { type, heading: "Pricing", subheading: null, plans: [{ name: "Standard", price: "₹999", period: "per month", features: ["Feature one", "Feature two"], ctaLabel: "Choose", ctaHref: "#contact", highlighted: true }] };
    case "faq":
      return { type, heading: "Questions", items: [{ question: "A common question?", answer: "A clear answer." }] };
    case "text":
      return { type, heading: "About us", body: "Write a few paragraphs here." };
    case "image":
      return { type, imageUrl: null, alt: "", caption: null };
    case "cta":
      return { type, heading: "Ready to start?", subheading: null, ctaLabel: "Contact us", ctaHref: "#contact" };
    case "form":
      return { type, heading: "Get in touch", subheading: "Leave your details and we'll call you back.", formId: null };
    case "booking":
      return { type, heading: "Book a time", subheading: "Pick a slot that suits you.", calendarId: null };
    case "video":
      return { type, heading: "Watch this first", subheading: null, videoUrl: "", ctaLabel: "Book your call", ctaHref: POPUP_HREF, ctaDelaySeconds: 0 };
    case "countdown":
      return { type, heading: "Starts in", endsAt: new Date(Math.ceil(Date.now() / 3_600_000) * 3_600_000 + 3 * 86_400_000).toISOString(), expiredText: "It's started! Join now.", ctaLabel: "Save my seat", ctaHref: POPUP_HREF };
    case "code":
      return { type, html: '<div style="padding:48px 16px;text-align:center;font-family:system-ui,sans-serif">\n  <h2>Your custom section</h2>\n  <p>Paste your own HTML, CSS and JavaScript here.</p>\n</div>' };
  }
}

/** Days, hours, minutes and seconds left until a date-time (all 0 once passed; null if unreadable). */
export function timeLeft(endsAt: string, now = Date.now()): { days: number; hours: number; minutes: number; seconds: number; done: boolean } | null {
  const t = Date.parse(endsAt.trim());
  if (!endsAt.trim() || Number.isNaN(t)) return null;
  const left = Math.max(0, Math.floor((t - now) / 1000));
  return { days: Math.floor(left / 86_400), hours: Math.floor((left % 86_400) / 3600), minutes: Math.floor((left % 3600) / 60), seconds: left % 60, done: left === 0 };
}
