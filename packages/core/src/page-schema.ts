import { z } from "zod";

/**
 * Pages are a list of typed sections that our components render (no drag-and-drop canvas).
 * The same schema is what an AI model fills in, what the editor changes, and what visitors see.
 * Every field is required (nullable when optional) so it works with strict structured outputs
 * from Claude, OpenAI and Grok alike. Browser-safe: no server imports.
 */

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
] as const;

export const sectionSchema = z.discriminatedUnion("type", SECTION_SCHEMAS);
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
  sections: z.array(sectionSchema).describe("4 to 9 sections, usually starting with a hero and ending with a call to action"),
});
export type AiPage = z.infer<typeof aiPageSchema>;

/** What an AI model returns when rewriting or adding one section. */
export const aiSectionSchema = z.object({ section: sectionSchema });

/** A stored section: the same fields plus a stable id for editing. */
export type StoredSection = Section & { id: string };
export type PageContent = {
  theme: z.infer<typeof themeSchema>;
  seo: z.infer<typeof seoSchema>;
  sections: StoredSection[];
};

export const pageContentSchema = z.object({
  theme: themeSchema,
  seo: seoSchema,
  sections: z.array(z.intersection(sectionSchema, z.object({ id: z.string().min(1).max(64) }))).max(40),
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
  }
}
