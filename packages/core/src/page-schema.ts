import { z } from "zod";
import { isFontName } from "./fonts";
import { cleanPopupImage } from "./popup-header";
import { pagePopupsSchema, type PagePopupEntry } from "./page-popups";
import { cleanButtonEvents, POPUP_HREF, type ButtonEvents } from "./page-links";
import { SOCIAL_NETWORK_KEYS } from "./social-networks";

export { buttonEventOf, cleanButtonEvents, EVERGREEN_MAX_MINUTES, evergreenMinutes, HEX_COLOR, POPUP_HREF, safeHref, safeImageUrl, timeLeft } from "./page-links";
export type { ButtonEvent, ButtonEvents } from "./page-links";
export { SOCIAL_NETWORKS, SOCIAL_NETWORK_KEYS, type SocialNetwork } from "./social-networks";
export { mapLinks } from "./page-links";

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

/** A picture beside a heading, text, a ticked list and an optional button (GHL's image feature), on either side. */
export const splitSection = z.object({
  type: z.literal("split"),
  heading: z.string().nullable(),
  body: z.string().describe("A short paragraph; separate paragraphs with a blank line"),
  bullets: z.array(z.object({ text: z.string() })).max(8).describe("0 to 6 short benefit lines, shown with ticks"),
  imageUrl,
  imageSide: z.enum(["left", "right"]),
  ctaLabel: z.string().nullable(),
  ctaHref: href,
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

/** Order form (GHL's order form element): a product's checkout on the page, so visitors pay without leaving it. */
export const checkoutSection = z.object({
  type: z.literal("checkout"),
  heading: z.string().nullable(),
  subheading: z.string().nullable(),
  productId: z.string().nullable().describe("Id of one of the business's products (list_products), or null"),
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

/**
 * The locked video of a paid VSL funnel (docs/FUNNELS.md "Paid VSL call booking"): only people who paid (or open their
 * own watch link) can play it; no seeking or speed change, it pauses when the tab is hidden, and the button appears once
 * they've actually watched `unlockMinutes` (null: the funnel's "Book button after" setting). Not for AI pages.
 */
export const vslWatchSection = z.object({
  type: z.literal("vsl_watch"),
  heading: z.string().nullable(),
  subheading: z.string().nullable(),
  videoUrl: z.string().describe("YouTube (unlisted), Vimeo or .mp4 link"),
  unlockMinutes: z.number().min(0).max(600).nullable().describe("Minutes; 0.5 is 30 seconds. Only for a page outside a funnel: on a funnel's watch page it's cleared on save and the funnel's book_after_minutes applies (update_paid_vsl_funnel)"),
  ctaLabel: z.string(),
  ctaHref: href,
  /** Added to the contact when the button unlocks (starts "Tag added" automations). */
  unlockTag: z.string().max(50).nullable(),
  /** Shown instead of the video to anyone without access. */
  lockedText: z.string().nullable(),
});

export const countdownSection = z.object({
  type: z.literal("countdown"),
  heading: z.string().nullable(),
  endsAt: z.string().describe('When it ends: an ISO date-time like "2026-03-14T19:00:00+05:30", "evergreen:<minutes>" for a timer that starts at each visitor\'s first visit (e.g. "evergreen:1440" for 24 hours), or "" if unknown'),
  expiredText: z.string().describe("Shown once the time has passed"),
  ctaLabel: z.string().nullable(),
  ctaHref: href,
  onExpire: z
    .enum(["text", "hide", "redirect"])
    .optional()
    .describe('When the time is up: "text" shows expiredText (the default), "hide" removes the whole section, "redirect" sends the visitor to expireHref'),
  expireHref: z.string().optional().describe('With onExpire "redirect": a page path like "/offer-closed" or a full https:// URL'),
});

/** A grid of pictures (results, the clinic, events), each with a description and an optional caption. */
export const gallerySection = z.object({
  type: z.literal("gallery"),
  heading: z.string().nullable(),
  subheading: z.string().nullable(),
  items: z.array(z.object({ imageUrl, alt: z.string(), caption: z.string().nullable() })).max(24).describe("2 to 12 pictures"),
});

/** A row of logos ("As featured in", partners, clients), shown in grey. */
export const logosSection = z.object({
  type: z.literal("logos"),
  heading: z.string().nullable().describe('e.g. "As featured in"'),
  items: z.array(z.object({ imageUrl, alt: z.string().describe("The company's name") })).max(16).describe("3 to 8 logos"),
});

/** "How it works": numbered steps, each with a title and a sentence. */
export const stepsSection = z.object({
  type: z.literal("steps"),
  heading: z.string(),
  subheading: z.string().nullable(),
  items: z.array(z.object({ title: z.string(), description: z.string() })).describe("3 to 5 steps, in order"),
});

/** The team: a photo, name, role and a short bio per person. */
export const teamSection = z.object({
  type: z.literal("team"),
  heading: z.string().nullable(),
  subheading: z.string().nullable(),
  items: z
    .array(z.object({ imageUrl, name: z.string(), role: z.string().nullable(), bio: z.string().nullable() }))
    .max(24)
    .describe("1 to 8 people"),
});

/** The business's social profiles as coloured buttons. */
export const socialSection = z.object({
  type: z.literal("social"),
  heading: z.string().nullable(),
  links: z.array(z.object({ network: z.enum(SOCIAL_NETWORK_KEYS), href })).max(8),
});

/** A Google map of the business's address (no API key: Google's public embed), with a "Get directions" link. */
export const mapSection = z.object({
  type: z.literal("map"),
  heading: z.string().nullable(),
  address: z.string().max(300).describe("The business's address or Google Maps place name"),
  zoom: z.number().int().min(3).max(20).describe("15 shows the area, 17 the street, 12 the city"),
});


const menuLinks = (max: number) => z.array(z.object({ label: z.string(), href })).max(max);

/** The site's menu bar: logo (or the business name), links to sections or other pages, and an optional button. */
export const headerSection = z.object({
  type: z.literal("header"),
  brandName: z.string().describe("Shown when there is no logo"),
  imageUrl: imageUrl.describe("Logo: https:// image URL, or null to show the name"),
  links: menuLinks(8).describe("Up to 6 menu links"),
  ctaLabel: z.string().nullable(),
  ctaHref: href,
  sticky: z.boolean().describe("Stays at the top of the screen while scrolling"),
});

/** A progress bar for multi-step funnels ("Almost there: step 2 of 2"), filled to a percentage. */
export const progressSection = z.object({
  type: z.literal("progress"),
  label: z.string(),
  percent: z.number().int().min(0).max(100),
});

/** An audio player for an https .mp3 / .m4a / .ogg / .wav link (a podcast episode, a guided audio). */
export const audioSection = z.object({
  type: z.literal("audio"),
  heading: z.string().nullable(),
  audioUrl: z.string().describe('https link to an audio file, or "" if none was given (never invent links)'),
});

/** Tabs: a heading and 2 to 6 tabs (a label and a paragraph each), e.g. "Who it's for", "What you get", "How it works". */
export const tabsSection = z.object({
  type: z.literal("tabs"),
  heading: z.string().nullable(),
  items: z.array(z.object({ label: z.string().describe("A short tab name (1 to 3 words)"), body: z.string() })).max(6).describe("2 to 4 tabs"),
});

/** An image slider (carousel): pictures one at a time with arrows and dots, optionally moving on by itself. */
export const sliderSection = z.object({
  type: z.literal("slider"),
  heading: z.string().nullable(),
  slides: z.array(z.object({ imageUrl, alt: z.string(), caption: z.string().nullable() })).max(12),
  autoplay: z.boolean().describe("Moves to the next picture every 5 seconds"),
});

/** The account's real reviews (docs/REPUTATION.md "Reviews widget"): the ones the team shows, each allowed by the customer. */
export const reviewsSection = z.object({
  type: z.literal("reviews"),
  heading: z.string().nullable(),
  limit: z.number().int().min(1).max(24).describe("How many reviews to show, newest first"),
});

/** The order the visitor just paid for, on a thank-you page (docs/FUNNELS.md "Order confirmation"): products, add-ons, discount, tax and total. Hidden when the page wasn't opened from a checkout. */
export const orderConfirmationSection = z.object({
  type: z.literal("orderConfirmation"),
  heading: z.string().nullable().describe("Shown above the order; {{first_name}} is the buyer's first name"),
  note: z.string().nullable().describe("A line under the total, e.g. where the receipt was sent or what happens next"),
});

/** A divider: a line, dots or just space between sections. */
export const dividerSection = z.object({
  type: z.literal("divider"),
  style: z.enum(["line", "dots", "space"]),
  size: z.enum(["sm", "md", "lg"]).describe("How much space around it"),
});

/** A thin announcement bar (an offer, an event, a deadline): a short line, an optional countdown and button; can stay at the top. */
export const barSection = z.object({
  type: z.literal("bar"),
  text: z.string().describe("One short line"),
  endsAt: z.string().describe('Optional countdown to an ISO date-time, "evergreen:<minutes>" from each visitor\'s first visit, or "" for none; the timer is hidden once it has passed'),
  ctaLabel: z.string().nullable(),
  ctaHref: href,
  sticky: z.boolean().describe("Stays at the top of the screen while scrolling"),
});

/** The site's footer: name or tagline, contact lines and links; "© year business" is added under it. */
export const footerSection = z.object({
  type: z.literal("footer"),
  heading: z.string().nullable(),
  body: z.string().nullable().describe("Address, phone, hours; separate lines with a line break"),
  links: menuLinks(12),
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
  splitSection,
  ctaSection,
  formSection,
  bookingSection,
  checkoutSection,
  videoSection,
  countdownSection,
  gallerySection,
  sliderSection,
  tabsSection,
  reviewsSection,
  orderConfirmationSection,
  logosSection,
  stepsSection,
  teamSection,
  socialSection,
  mapSection,
  headerSection,
  footerSection,
  barSection,
  progressSection,
  audioSection,
  dividerSection,
  codeSection,
  vslWatchSection,
] as const;

export const sectionSchema = z.discriminatedUnion("type", SECTION_SCHEMAS);
/**
 * What AI models fill in: every section but the order form (a real product), the locked paid-VSL video (it needs a funnel and payment), custom code (only people add code), the picture-only ones (gallery,
 * logos), which need the account's real pictures, the team (real people), social links (real profiles), the site's menu bar,
 * footer and announcement bar (shared across a site's pages), the progress bar and audio player (funnel steps and real
 * files), the map (a real address), the image slider (real pictures), dividers (layout only), reviews (real customers' words)
 * and the order confirmation (the buyer's real order).
 */
const NOT_FOR_AI: readonly unknown[] = [checkoutSection, vslWatchSection, codeSection, gallerySection, logosSection, teamSection, socialSection, headerSection, footerSection, barSection, progressSection, audioSection, mapSection, sliderSection, dividerSection, reviewsSection, orderConfirmationSection];
const aiSectionUnion = z.discriminatedUnion("type", SECTION_SCHEMAS.filter((x) => !NOT_FOR_AI.includes(x)) as unknown as [typeof heroSection, ...(typeof heroSection)[]]);
export type Section = z.infer<typeof sectionSchema>;
export type SectionType = Section["type"];
export const SECTION_TYPES = SECTION_SCHEMAS.map((s) => s.shape.type.value) as SectionType[];
/** The section types the AI page builder can write (not custom code, gallery, logos, team, social links, header, footer or map). */
export const AI_SECTION_TYPES = SECTION_SCHEMAS.filter((x) => !NOT_FOR_AI.includes(x)).map((s) => s.shape.type.value) as SectionType[];

export const SECTION_LABELS: Record<SectionType, string> = {
  hero: "Hero",
  features: "Features",
  stats: "Numbers",
  testimonials: "Testimonials",
  pricing: "Pricing",
  faq: "FAQ",
  text: "Text",
  image: "Image",
  split: "Image and text",
  cta: "Call to action",
  form: "Form",
  booking: "Booking calendar",
  checkout: "Order form",
  video: "Video",
  countdown: "Countdown",
  gallery: "Gallery",
  slider: "Image slider",
  tabs: "Tabs",
  reviews: "Reviews",
  orderConfirmation: "Order confirmation",
  logos: "Logos",
  steps: "Steps",
  team: "Team",
  social: "Social links",
  map: "Map",
  header: "Header menu",
  footer: "Footer",
  bar: "Announcement bar",
  progress: "Progress bar",
  audio: "Audio",
  divider: "Divider / space",
  code: "Custom code",
  vsl_watch: "Locked video (paid VSL)",
};

export const themeSchema = z.object({
  primaryColor: z.string().describe("Brand colour as #rrggbb"),
  style: z.enum(["light", "dark"]),
  font: z.enum(["sans", "serif"]),
});

/** A page font: one family name (Google fonts are loaded on the page), or "" for the page's Modern / Classic font. */
const pageFont = z
  .string()
  .trim()
  .max(40)
  .refine((v) => v === "" || isFontName(v), "Use a Google font name like Poppins")
  .describe('A Google font name, e.g. Poppins, DM Sans or Playfair Display; "" for the default');

/**
 * The stored theme: the AI's theme plus optional fonts (GHL's typography settings): `headingFont` for headings,
 * `bodyFont` for everything else, each any Google font. Unset or "" keeps the Modern / Classic `font`.
 * docs/FUNNELS.md "Page fonts".
 */
const tokenColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, "Use a colour like #1f2937");
const tokenRadius = z.number().int().min(0).max(40);

/**
 * A page's theme tokens (docs/FUNNELS.md "Funnel theme"; page-tokens.ts renders them): background, cards, text,
 * headings, secondary text, lines, the brand colour's gradient partner for buttons, button text and corner radii.
 * Every one optional; unset keeps the page's usual look.
 */
export const pageTokensSchema = z
  .object({
    background: tokenColor,
    surface: tokenColor,
    text: tokenColor,
    heading: tokenColor,
    muted: tokenColor,
    border: tokenColor,
    accent2: tokenColor,
    buttonText: tokenColor,
    radius: tokenRadius,
    buttonRadius: tokenRadius,
  })
  .partial();

/** Changes to a page's tokens: a value sets it, null clears it, a missing key keeps it. */
export const pageTokensPatchSchema = z
  .object({
    background: tokenColor.nullable(),
    surface: tokenColor.nullable(),
    text: tokenColor.nullable(),
    heading: tokenColor.nullable(),
    muted: tokenColor.nullable(),
    border: tokenColor.nullable(),
    accent2: tokenColor.nullable(),
    buttonText: tokenColor.nullable(),
    radius: tokenRadius.nullable(),
    buttonRadius: tokenRadius.nullable(),
  })
  .partial();

export const storedThemeSchema = themeSchema.extend({ headingFont: pageFont.optional(), bodyFont: pageFont.optional(), tokens: pageTokensSchema.optional() });
export type PageTheme = z.infer<typeof storedThemeSchema>;

export { pageFonts } from "./fonts";

const seoSchema = z.object({ title: z.string(), description: z.string() });

/**
 * Stored search details: the AI's title and description plus a share image (og:image, an https link) and
 * "hide from search engines" (noindex, also left out of the domain's sitemap). docs/FUNNELS.md "Site settings".
 */
const storedSeoSchema = seoSchema.extend({
  image: z
    .string()
    .max(1000)
    .refine((v) => v.trim() === "" || cleanPopupImage(v) !== null, "Use an https:// image link for the share image")
    .optional(),
  noindex: z.boolean().optional(),
});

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

export const buttonEventsSchema = z.unknown().transform(cleanButtonEvents);

/** A stored section: the same fields plus a stable id for editing (and its buttons' Meta events, if any). */
/** A section's own background (docs/FUNNELS.md "Section backgrounds"); none = the page's. */
export const SECTION_TONES = ["soft", "brand", "dark", "light"] as const;
export type SectionTone = (typeof SECTION_TONES)[number];

/** `globalId`: the global section this is a copy of (docs/FUNNELS.md "Global sections"). */
/** `hideOn`: left out of the live page on phones or on computers (docs/FUNNELS.md "Show on phones or computers"). */
/** `tone`: the section's own background. */
export type StoredSection = Section & { id: string; events?: ButtonEvents; globalId?: string; hideOn?: "mobile" | "desktop"; tone?: SectionTone };

/** A page's popup form: buttons linking to "#popup" open it (a dialog on desktop, a bottom sheet on phones). */
export const popupSchema = z.object({
  formId: z.string().max(64).nullable(),
  /** The program's title in the pop-up header (docs/FORMS.md "Pop-up header"). */
  heading: z.string().max(200).nullable(),
  subheading: z.string().max(500).nullable(),
  /** The rest of the header; empty ones fall back to the form's own pop-up header. */
  image: z
    .string()
    .max(1000)
    .refine((v) => v.trim() === "" || cleanPopupImage(v) !== null, "Use an https:// image link")
    .nullable()
    .optional(),
  kicker: z.string().max(120).nullable().optional(),
  price: z.string().max(40).nullable().optional(),
  offer: z.string().max(160).nullable().optional(),
  /**
   * Opening by itself (docs/FUNNELS.md "Pop-up triggers"; GHL's pop-up timing): after some seconds, after scrolling
   * part of the page, or when the mouse leaves towards the browser's tabs (exit intent, computers only). Buttons and
   * "#popup" links open it as before. `autoRepeat`: once per visit (the tab), once a week, or on every page view.
   * Never again on that browser once the form was sent from the pop-up.
   */
  autoOpen: z.enum(["off", "delay", "scroll", "exit"]).optional(),
  autoDelay: z.number().int().min(1).max(300).optional(),
  autoScroll: z.number().int().min(10).max(100).optional(),
  autoRepeat: z.enum(["visit", "week", "always"]).optional(),
});
export type PagePopup = z.infer<typeof popupSchema>;

export type PageContent = {
  theme: PageTheme;
  seo: z.infer<typeof storedSeoSchema>;
  sections: StoredSection[];
  popup?: PagePopup | null;
  /** More pop-ups (docs/FUNNELS.md "Pop-ups"; page-popups.ts): "#popup:<id>" links open them. */
  popups?: PagePopupEntry[];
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

/** The most sections one page can have. */
export const MAX_PAGE_SECTIONS = 40;

const storedSectionSchema = z.intersection(
  sectionSchema,
  z.object({ id: z.string().min(1).max(64), events: buttonEventsSchema.optional(), globalId: z.string().uuid().optional(), hideOn: z.enum(["mobile", "desktop"]).optional(), tone: z.enum(SECTION_TONES).optional() }),
);

export const pageContentSchema = z.object({
  theme: storedThemeSchema,
  seo: storedSeoSchema,
  sections: z.array(storedSectionSchema).max(MAX_PAGE_SECTIONS),
  popup: popupSchema.nullable().optional(),
  popups: pagePopupsSchema.optional(),
  html: pageHtmlSchema.optional(),
  headCode: trackingCodeSchema.optional(),
  bodyCode: trackingCodeSchema.optional(),
});

export function parsePageContent(value: unknown): PageContent {
  return pageContentSchema.parse(value) as PageContent;
}

const FALLBACK_THEME = { primaryColor: "#4f46e5", style: "light", font: "sans" } as const;

/**
 * Reads stored page content that may not match the schema (seeded as `{}`, or saved before a section's shape
 * changed), keeping every part that is valid: an unreadable theme or SEO falls back to defaults, and sections that
 * don't parse are left out. `issues` says what was left out or replaced (empty when the content was valid), so the
 * editor can say so; the next save writes the readable version. Used where people open a page to edit it, so one bad
 * section never locks them out of the whole page.
 */
export function readPageContent(value: unknown): { content: PageContent; issues: string[] } {
  const strict = pageContentSchema.safeParse(value);
  if (strict.success) return { content: strict.data as PageContent, issues: [] };
  const raw = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  const issues: string[] = [];
  const pick = <T,>(schema: z.ZodType<T>, v: unknown): T | undefined => {
    const r = schema.safeParse(v);
    return r.success ? r.data : undefined;
  };
  const theme = pick(storedThemeSchema, raw.theme) ?? pick(themeSchema, raw.theme);
  if (!theme) issues.push("The page's colours and font couldn't be read, so the defaults are used.");
  const seo = pick(storedSeoSchema, raw.seo);
  if (!seo && raw.seo !== undefined) issues.push("The page's search settings couldn't be read, so they were cleared.");
  const sections: z.infer<typeof storedSectionSchema>[] = [];
  const seen = new Set<string>();
  let dropped = 0;
  for (const item of Array.isArray(raw.sections) ? raw.sections : []) {
    const section = pick(storedSectionSchema, item);
    if (!section || seen.has(section.id) || sections.length >= MAX_PAGE_SECTIONS) {
      dropped++;
      continue;
    }
    seen.add(section.id);
    sections.push(section);
  }
  if (dropped) issues.push(`${dropped} section${dropped === 1 ? "" : "s"} couldn't be read and ${dropped === 1 ? "was" : "were"} left out.`);
  const content: Record<string, unknown> = { theme: theme ?? { ...FALLBACK_THEME }, seo: seo ?? { title: "", description: "" }, sections };
  for (const [key, schema, label] of [
    ["popup", popupSchema.nullable(), "pop-up"],
    ["popups", pagePopupsSchema, "pop-ups"],
    ["html", pageHtmlSchema, "HTML"],
    ["headCode", trackingCodeSchema, "head code"],
    ["bodyCode", trackingCodeSchema, "body code"],
  ] as const) {
    if (raw[key] === undefined) continue;
    const v = pick(schema as z.ZodType<unknown>, raw[key]);
    if (v === undefined) issues.push(`The page's ${label} couldn't be read and was left out.`);
    else content[key] = v;
  }
  const result = pageContentSchema.safeParse(content);
  // Every part was checked on its own, so this only fails if a rule spans parts; then start from a blank page.
  if (!result.success) return { content: { theme: { ...FALLBACK_THEME }, seo: { title: "", description: "" }, sections: [] } as PageContent, issues: ["The page's content couldn't be read, so it opens blank."] };
  if (!issues.length) issues.push("Part of the page couldn't be read and was left out.");
  return { content: result.data as PageContent, issues };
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
    case "checkout":
      return { type, heading: "Get instant access", subheading: null, productId: null };
    case "video":
      return { type, heading: "Watch this first", subheading: null, videoUrl: "", ctaLabel: "Book your call", ctaHref: POPUP_HREF, ctaDelaySeconds: 0 };
    case "vsl_watch":
      return { type, heading: "Watch this before you book", subheading: null, videoUrl: "", unlockMinutes: 10, ctaLabel: "Book your call", ctaHref: "#", unlockTag: null, lockedText: "This video is for people who registered. Open the link in your email to watch." };
    case "countdown":
      return { type, heading: "Starts in", endsAt: new Date(Math.ceil(Date.now() / 3_600_000) * 3_600_000 + 3 * 86_400_000).toISOString(), expiredText: "It's started! Join now.", ctaLabel: "Save my seat", ctaHref: POPUP_HREF };
    case "gallery":
      return { type, heading: "Gallery", subheading: null, items: [1, 2, 3].map((n) => ({ imageUrl: "", alt: `Picture ${n}`, caption: null })) };
    case "logos":
      return { type, heading: "As featured in", items: [1, 2, 3, 4].map((n) => ({ imageUrl: "", alt: `Company ${n}` })) };
    case "steps":
      return { type, heading: "How it works", subheading: null, items: [
        { title: "Book a call", description: "Pick a time that suits you." },
        { title: "Get your plan", description: "We work out what you need." },
        { title: "See results", description: "We do the work and keep you posted." },
      ] };
    case "team":
      return { type, heading: "Meet the team", subheading: null, items: [1, 2, 3].map((n) => ({ imageUrl: "", name: `Name ${n}`, role: "Role", bio: null })) };
    case "social":
      return { type, heading: "Follow us", links: [{ network: "instagram", href: "" }, { network: "facebook", href: "" }, { network: "youtube", href: "" }] };
    case "map":
      return { type, heading: "Find us", address: "", zoom: 15 };
    case "header":
      return { type, brandName: "Your business", imageUrl: null, links: [{ label: "Services", href: "#features" }, { label: "Pricing", href: "#pricing" }, { label: "FAQ", href: "#faq" }], ctaLabel: "Contact us", ctaHref: "#contact", sticky: true };
    case "footer":
      return { type, heading: "Your business", body: "Your address\nPhone or email", links: [{ label: "Privacy policy", href: "" }, { label: "Terms", href: "" }] };
    case "split":
      return { type, heading: "Why it works", body: "Say in a sentence or two what makes this different.", bullets: [{ text: "First benefit" }, { text: "Second benefit" }, { text: "Third benefit" }], imageUrl: null, imageSide: "left", ctaLabel: null, ctaHref: "#contact" };
    case "bar":
      return { type, text: "Limited offer: 20% off this week only", endsAt: "", ctaLabel: "Claim offer", ctaHref: POPUP_HREF, sticky: true };
    case "progress":
      return { type, label: "Almost there: step 2 of 2", percent: 50 };
    case "audio":
      return { type, heading: "Listen", audioUrl: "" };
    case "tabs":
      return { type, heading: "Everything you need to know", items: [
        { label: "Who it's for", body: "Say who this is for and the problem they have." },
        { label: "What you get", body: "List what's included." },
        { label: "How it works", body: "Explain the steps from signing up to getting results." },
      ] };
    case "slider":
      return { type, heading: null, slides: [1, 2, 3].map((n) => ({ imageUrl: "", alt: `Picture ${n}`, caption: null })), autoplay: true };
    case "divider":
      return { type, style: "line", size: "md" };
    case "reviews":
      return { type, heading: "What our customers say", limit: 6 };
    case "orderConfirmation":
      return { type, heading: "Thank you, {{first_name}}! Your order is confirmed", note: "We've emailed your receipt. Check your inbox for the next steps." };
    case "code":
      return { type, html: '<div style="padding:48px 16px;text-align:center;font-family:system-ui,sans-serif">\n  <h2>Your custom section</h2>\n  <p>Paste your own HTML, CSS and JavaScript here.</p>\n</div>' };
  }
}
