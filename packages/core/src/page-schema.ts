import { z } from "zod";
import { isFontName } from "./fonts";
import { cleanPopupImage } from "./popup-header";
import { MAX_PAGE_POPUPS, pagePopupSchema, pagePopupsSchema, type PagePopupEntry } from "./page-popups";
import { cleanButtonEvents, POPUP_HREF, type ButtonEvents } from "./page-links";
import { SOCIAL_NETWORK_KEYS } from "./social-networks";
import { BOOKING_CARD_SHADOWS, BOOKING_LOOK_COLORS, BOOKING_LOOK_SIZES } from "./page-tree/booking-look";
import { customCssProblem, nodeCssProblem } from "./page-tree/custom-css";
import { ICONS } from "./page-tree/icons";
import { colorValue, NATIVE_PROPS } from "./page-tree/native";
import { MAX_TREE_BLOCKS, PANEL_GROUPS, MAX_TREE_DEPTH, MAX_TREE_NODES, type PageNode } from "./page-tree/types";
import { applySectionsToTree, diffProps, isBlockType, isLayoutType, mergeProps, nodeFromSection, sectionFromNode, sectionsOf } from "./page-tree/walk";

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

export { ICONS };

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

const lookColor = z.string().trim().regex(/^(#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?|transparent|brand)$/, "Use a colour like #1f2937, transparent or brand");
const lookSize = (min: number, max: number) => z.number().min(min).max(max);

/**
 * A booking calendar block's own look (docs/FUNNELS.md "Booking calendar look"; page-tree/booking-look.ts draws it):
 * scrollbar, time buttons, days, card, lines, font, step indicator, buttons and inputs. Every key optional; unset keeps
 * the theme-matched default. Colours #rrggbb, #rrggbbaa, "transparent" or "brand"; sizes in px.
 */
export const bookingLookSchema = z
  .object({
    ...(Object.fromEntries(BOOKING_LOOK_COLORS.map((k) => [k, lookColor])) as Record<(typeof BOOKING_LOOK_COLORS)[number], typeof lookColor>),
    ...(Object.fromEntries(Object.entries(BOOKING_LOOK_SIZES).map(([k, [min, max]]) => [k, lookSize(min, max)])) as Record<keyof typeof BOOKING_LOOK_SIZES, z.ZodNumber>),
    cardShadow: z.enum(BOOKING_CARD_SHADOWS),
    fontFamily: z.string().trim().min(1).max(40).regex(/^[A-Za-z0-9 ]+$/, "Use a font name like Poppins"),
    showSteps: z.boolean(),
  })
  .partial();
export type BookingLookInput = z.infer<typeof bookingLookSchema>;

export const bookingSection = z.object({
  type: z.literal("booking"),
  heading: z.string().nullable(),
  subheading: z.string().nullable(),
  calendarId: z.string().nullable().describe("Id of one of the business's booking calendars (from the list you're given), or null"),
  /** Its own look (scrollbar, times, days, card…); see bookingLookSchema. */
  look: bookingLookSchema.optional(),
});

/** Order form (GHL's order form element): a product's checkout on the page, so visitors pay without leaving it. */
export const checkoutSection = z.object({
  type: z.literal("checkout"),
  heading: z.string().nullable(),
  subheading: z.string().nullable(),
  productId: z.string().nullable().describe("Id of one of the business's products (list_products), or null"),
});

/**
 * A video's border and glow (docs/FUNNELS.md "Video border and glow"), on the Video and Locked video sections as on the
 * video element. Optional, so AI models and older pages leave them out (off).
 */
const videoFrameFields = {
  border: z.boolean().optional().describe("A border around the player, following its corner radius (off unless set)"),
  borderColor: colorValue.nullable().optional().describe('The border and glow colour: "brand" or null (the default) follows the page\'s brand colour; or a colour like #f97316'),
  borderWidth: z.number().min(1).max(12).optional().describe("Border thickness in px (default 2)"),
  glow: z.boolean().optional().describe("A soft glow around the player in the border colour (with or without the border)"),
};

export const videoSection = z.object({
  type: z.literal("video"),
  heading: z.string().nullable(),
  subheading: z.string().nullable(),
  videoUrl: z.string().describe('YouTube (unlisted is fine), Vimeo or Loom link, or "" if the user gave none (never invent links)'),
  ctaLabel: z.string().nullable().describe("Button under the video, or null for none"),
  ctaHref: href,
  ctaDelaySeconds: z.number().int().describe("Show the button only after this many seconds of the video (0 = straight away)"),
  ...videoFrameFields,
});

/** The most characters a locked video's own button HTML may have. */
export const VSL_BUTTON_HTML_MAX = 20_000;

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
  /**
   * The line under the video until the button appears: unset is VSL_UNLOCK_NOTE, "" hides it, other text replaces
   * it ({time} is the time left). Optional, so AI models and older pages leave it out.
   */
  unlockNote: z
    .string()
    .max(200)
    .nullable()
    .optional()
    .describe('The line under the video until the button appears. Leave out for "Keep watching: the button to book your call appears in {time}."; "" hides it; {time} is the time left (m:ss)'),
  /**
   * Your own button in place of "Book your call" (docs/FUNNELS.md "Your own Book button"): HTML and CSS drawn in its own
   * shadow root (the page's styles can't reach it, its CSS can't reach the page). {href} is the buyer's booking link.
   * Empty, or without a usable {href} link: the default button. Sent only once the video unlocks.
   */
  unlockButtonHtml: z
    .string()
    .max(VSL_BUTTON_HTML_MAX)
    .nullable()
    .optional()
    .describe('Your own HTML/CSS for the button that appears when the video unlocks, e.g. <a href="{href}" class="b">Book my call</a><style>.b{…}</style>. {href} becomes the buyer\'s booking link (same tab). Scripts and on* handlers are removed; leave out or "" for the default button'),
  ...videoFrameFields,
});

export { VSL_UNLOCK_NOTE, vslUnlockNote } from "./vsl-note";

export const countdownSection = z.object({
  type: z.literal("countdown"),
  heading: z.string().nullable(),
  endsAt: z.string().describe('When it ends: an ISO date-time like "2026-03-14T19:00:00+05:30", "evergreen:<minutes>" for a timer that starts at each visitor\'s first visit (e.g. "evergreen:1440" for 24 hours), or "" if unknown'),
  expiredText: z.string().describe("Shown once the time has passed"),
  ctaLabel: z.string().nullable(),
  ctaHref: href,
  // nullish, not optional: OpenAI and xAI structured outputs refuse a field that is only optional ("Write it with AI").
  onExpire: z
    .enum(["text", "hide", "redirect"])
    .nullish()
    .describe('When the time is up: "text" shows expiredText (the default), "hide" removes the whole section, "redirect" sends the visitor to expireHref'),
  expireHref: z.string().nullish().describe('With onExpire "redirect": a page path like "/offer-closed" or a full https:// URL'),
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
/**
 * A section as an AI model fills it in: without its optional extras (a countdown's onExpire / expireHref), which the
 * editor sets later. Strict structured outputs (OpenAI, Grok, OpenRouter) need every field required (nullable when
 * optional); an optional one fails the whole request.
 */
function forAi(schema: (typeof SECTION_SCHEMAS)[number]) {
  const optional = Object.entries(schema.shape).filter(([, v]) => v instanceof z.ZodOptional);
  return optional.length ? (schema as z.ZodObject).omit(Object.fromEntries(optional.map(([k]) => [k, true])) as never) : schema;
}
const aiSectionUnion = z.discriminatedUnion("type", SECTION_SCHEMAS.filter((x) => !NOT_FOR_AI.includes(x)).map(forAi) as unknown as [typeof heroSection, ...(typeof heroSection)[]]);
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
/** `hideUntilVideoUnlocks`: left out of the page until the locked video's button unlocks (docs/FUNNELS.md "Hide until the video unlocks"). */
export type StoredSection = Section & { id: string; events?: ButtonEvents; globalId?: string; hideOn?: "mobile" | "desktop"; hideUntilVideoUnlocks?: boolean; tone?: SectionTone };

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
  /** The page's own CSS (builder Theme panel → Custom CSS), drawn after the page's styles. Loads nothing: see customCssSchema. */
  customCss?: string;
  /**
   * Content v2 (docs/FUNNELS.md "Page builder"): the page tree. When set, it's what's drawn, and `sections` is derived
   * from it on save (every block in page order), so v1 readers keep working.
   */
  version?: 2;
  root?: PageNode[];
};

/** Head or body tracking code (site, funnel or page): at most 20,000 characters. */
export const MAX_TRACKING_CODE = 20_000;
export const trackingCodeSchema = z.string().max(MAX_TRACKING_CODE, "Keep the code under 20,000 characters");

/** A page's custom CSS (page-tree/custom-css.ts): at most 20,000 characters, loading nothing. */
export const customCssSchema = z.string().superRefine((v, ctx) => {
  const problem = customCssProblem(v);
  if (problem) ctx.addIssue({ code: "custom", message: problem });
});

/** Website pages: the largest HTML document a page may hold. */
export const MAX_PAGE_HTML = 400_000;
export const pageHtmlSchema = z.string().trim().min(1, "Add the page's HTML").max(MAX_PAGE_HTML, "The page is too large (400 KB at most)");
export const isHtmlPage = (content: Pick<PageContent, "html">): boolean => typeof content.html === "string";

/** The most sections one page can have. */
export const MAX_PAGE_SECTIONS = 40;

const storedSectionSchema = z.intersection(
  sectionSchema,
  z.object({ id: z.string().min(1).max(64), events: buttonEventsSchema.optional(), globalId: z.string().uuid().optional(), hideOn: z.enum(["mobile", "desktop"]).optional(), hideUntilVideoUnlocks: z.boolean().optional(), tone: z.enum(SECTION_TONES).optional() }),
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
  customCss: customCssSchema.optional(),
});

export function parsePageContent(value: unknown): PageContent {
  if (isTreeContent(value)) return parseTreeContent(value, "strict").content;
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
  if (isTreeContent(value)) {
    try {
      return parseTreeContent(value, "strict");
    } catch {
      return parseTreeContent(value, "lenient");
    }
  }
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
  if (raw.popups !== undefined) {
    const { popups, dropped: lost } = readPagePopups(raw.popups);
    if (popups.length) content.popups = popups;
    if (lost) issues.push(`${lost} pop-up${lost === 1 ? "" : "s"} couldn't be read and ${lost === 1 ? "was" : "were"} left out.`);
  }
  for (const [key, schema, label] of [
    ["popup", popupSchema.nullable(), "pop-up"],
    ["html", pageHtmlSchema, "HTML"],
    ["headCode", trackingCodeSchema, "head code"],
    ["bodyCode", trackingCodeSchema, "body code"],
    ["customCss", customCssSchema, "custom CSS"],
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

/**
 * A stored page's pop-ups read one by one (W4's `pagePopupsSchema`, page-popups.ts), for pages that don't pass as a
 * whole: each one that reads is kept (older ones get today's defaults for trigger, frequency, size and position); one
 * that doesn't, repeats an id, shows more than one thing or nothing, or is past the limit is left out and counted.
 */
export function readPagePopups(raw: unknown): { popups: PagePopupEntry[]; dropped: number } {
  const whole = pagePopupsSchema.safeParse(raw);
  if (whole.success) return { popups: whole.data, dropped: 0 };
  const popups: PagePopupEntry[] = [];
  let dropped = 0;
  for (const item of Array.isArray(raw) ? raw : []) {
    const r = pagePopupSchema.safeParse(item);
    const p = r.success ? r.data : null;
    const shows = p ? [p.formId, p.calendarId, p.productId].filter(Boolean).length : 0;
    if (!p || popups.length >= MAX_PAGE_POPUPS || popups.some((x) => x.id === p.id) || shows > 1 || (shows === 0 && !p.message?.heading && !p.message?.body)) {
      dropped++;
      continue;
    }
    popups.push(p);
  }
  return { popups, dropped };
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

// ---- Content v2: the page tree (docs/FUNNELS.md "Page builder"; page-tree/) ----

/** Stored content that holds a page tree. */
export const isTreeContent = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value) && ((value as { version?: unknown }).version === 2 || Array.isArray((value as { root?: unknown }).root));

const NODE_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Which nodes may hold which: the root holds sections and blocks; sections and columns rows, groups (Tabs, Accordion),
 * elements and blocks; rows columns; a group its own panels (tab_group: tabs; accordion: items); a panel rows, elements
 * and blocks (no group straight inside a panel).
 */
export function canContain(parent: string | null, child: string): boolean {
  const panel = child === "tab" || child === "accordion_item";
  const group = child === "tab_group" || child === "accordion";
  if (parent === null) return child === "section" || isBlockType(child);
  if (parent === "section" || parent === "column") return child !== "section" && child !== "column" && !panel;
  if (parent === "row") return child === "column";
  if (parent === "tab_group") return child === "tab";
  if (parent === "accordion") return child === "accordion_item";
  if (parent === "tab" || parent === "accordion_item") return child !== "section" && child !== "column" && !panel && !group;
  return false;
}

class TreeError extends Error {}

type TreeMode = "strict" | "lenient";

/**
 * Checks a tree: node ids (unique), types, where each may go, props (native: page-tree/native.ts; blocks: their v1
 * section schema), per-device changes and visibility. Strict throws on the first problem; lenient leaves bad nodes
 * out and says so in `issues`.
 */
function parseTree(raw: unknown, mode: TreeMode, issues: string[]): PageNode[] {
  const ids = new Set<string>();
  let count = 0;
  const fail = (msg: string): null => {
    if (mode === "strict") throw new TreeError(msg);
    issues.push(msg);
    return null;
  };
  const cleanProps = (type: string, props: Record<string, unknown>, id: string): Record<string, unknown> | null => {
    if (isBlockType(type)) {
      const r = storedSectionSchema.safeParse({ ...props, type, id });
      if (!r.success) return null;
      return nodeFromSection(r.data as StoredSection).props;
    }
    const schema = NATIVE_PROPS[type as keyof typeof NATIVE_PROPS];
    const r = schema.safeParse(props);
    if (!r.success) return null;
    return Object.fromEntries(Object.entries(r.data).filter(([, v]) => v !== undefined));
  };
  const parseNode = (value: unknown, parentType: string | null, depth: number): PageNode | null => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return fail("A node isn't an object.");
    const v = value as Record<string, unknown>;
    const id = typeof v.id === "string" ? v.id : "";
    const type = typeof v.type === "string" ? v.type : "";
    if (!NODE_ID.test(id)) return fail(`A node has no valid id (${JSON.stringify(v.id ?? null)}).`);
    if (ids.has(id)) return fail(`Two nodes have the id "${id}".`);
    if (!isBlockType(type) ? !(type in NATIVE_PROPS) : !SECTION_TYPES.includes(type as SectionType)) return fail(`Node "${id}" has an unknown type "${type}".`);
    if (!canContain(parentType, type)) return fail(`A ${type} can't go ${parentType ? `in a ${parentType}` : "at the top of the page"} (node "${id}").`);
    if (depth > MAX_TREE_DEPTH) return fail(`Node "${id}" is nested too deep.`);
    if (++count > MAX_TREE_NODES) return fail(`A page can have at most ${MAX_TREE_NODES} parts.`);
    const rawProps = v.props && typeof v.props === "object" && !Array.isArray(v.props) ? (v.props as Record<string, unknown>) : {};
    const props = cleanProps(type, rawProps, id);
    if (!props) return fail(`Node "${id}" (${type}) has props that aren't valid.`);
    ids.add(id);
    const node: PageNode = { id, type, props };
    // Per-device changes: checked as the whole props a device shows, then kept as what differs.
    if (v.responsive && typeof v.responsive === "object") {
      const resp = v.responsive as Record<string, unknown>;
      let tabletProps = props;
      for (const device of ["tablet", "mobile"] as const) {
        const over = resp[device];
        if (!over || typeof over !== "object" || Array.isArray(over)) continue;
        const merged = mergeProps(tabletProps, over as Record<string, unknown>);
        const clean = cleanProps(type, merged, id);
        if (!clean) {
          fail(`Node "${id}" has ${device} changes that aren't valid; they were left out.`);
          continue;
        }
        const diff = diffProps(tabletProps, clean);
        if (Object.keys(diff).length) (node.responsive ??= {})[device] = diff;
        if (device === "tablet") tabletProps = clean;
      }
    }
    if (v.hidden && typeof v.hidden === "object") {
      const h = v.hidden as Record<string, unknown>;
      const hidden = Object.fromEntries((["desktop", "tablet", "mobile"] as const).filter((d) => h[d] === true).map((d) => [d, true]));
      if (Object.keys(hidden).length) node.hidden = hidden;
    }
    if (v.hideUntilVideoUnlocks === true) node.hideUntilVideoUnlocks = true;
    if (typeof v.globalId === "string" && z.string().uuid().safeParse(v.globalId).success) node.globalId = v.globalId;
    if (typeof v.name === "string" && v.name.trim()) node.name = v.name.trim().slice(0, 80);
    // Its own CSS (docs/FUNNELS.md "Element CSS"): kept only while it can be used.
    if (typeof v.css === "string" && v.css.trim()) {
      const problem = nodeCssProblem(v.css.trim());
      if (problem) fail(`Node "${id}" has CSS that can't be used (${problem}); it was left out.`);
      else node.css = v.css.trim();
    }
    if (isLayoutType(type)) {
      node.children = parseList(v.children, type, depth + 1);
      const group = PANEL_GROUPS[type];
      if (group && node.children.length > group.max) {
        fail(`${group.label}; the rest were left out (node "${id}").`);
        node.children = node.children.slice(0, group.max);
      }
    }
    else if (Array.isArray(v.children) && v.children.length) fail(`A ${type} can't hold other parts (node "${id}").`);
    return node;
  };
  const parseList = (value: unknown, parentType: string | null, depth: number): PageNode[] => {
    if (value === undefined || value === null) return [];
    if (!Array.isArray(value)) {
      fail("A list of nodes isn't a list.");
      return [];
    }
    return value.flatMap((x) => {
      const n = parseNode(x, parentType, depth);
      return n ? [n] : [];
    });
  };
  return parseList(raw, null, 0);
}

/** Checks a list of nodes as if at the top of a page (lenient: bad nodes are left out and named in `issues`). */
export function parseTreeNodes(raw: unknown): { root: PageNode[]; issues: string[] } {
  const issues: string[] = [];
  return { root: parseTree(raw, "lenient", issues), issues };
}

/** Equal JSON, whatever the key order (jsonb reorders keys). */
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === (b as unknown[]).length && a.every((x, i) => sameJson(x, (b as unknown[])[i]));
  const ka = Object.keys(a as object).filter((k) => (a as Record<string, unknown>)[k] !== undefined);
  const kb = Object.keys(b as object).filter((k) => (b as Record<string, unknown>)[k] !== undefined);
  return ka.length === kb.length && ka.every((k) => sameJson((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/**
 * Reads content v2. `sections` given beside the tree that differ from the tree's blocks were changed by a v1 editor or
 * MCP tool: the changes are applied to the tree first. The stored `sections` are always the tree's blocks.
 */
export function parseTreeContent(value: Record<string, unknown>, mode: TreeMode): { content: PageContent; issues: string[] } {
  const issues: string[] = [];
  let theme: PageTheme | undefined;
  let seo: z.infer<typeof storedSeoSchema> | undefined;
  if (mode === "strict") {
    theme = storedThemeSchema.parse(value.theme);
    seo = storedSeoSchema.parse(value.seo);
  } else {
    theme = storedThemeSchema.safeParse(value.theme).data ?? themeSchema.safeParse(value.theme).data;
    if (!theme) issues.push("The page's colours and font couldn't be read, so the defaults are used.");
    seo = storedSeoSchema.safeParse(value.seo).data;
  }
  let root: PageNode[];
  try {
    root = parseTree(value.root, mode, issues);
  } catch (e) {
    if (e instanceof TreeError) throw new z.ZodError([{ code: "custom", path: ["root"], message: e.message, input: value.root }]);
    throw e;
  }
  if (Array.isArray(value.sections)) {
    const incoming: StoredSection[] = [];
    for (const item of value.sections) {
      const r = storedSectionSchema.safeParse(item);
      if (r.success) incoming.push(r.data as StoredSection);
      else if (mode === "strict") throw r.error;
    }
    if (!sameJson(incoming, sectionsOf(root))) root = parseTree(applySectionsToTree(root, incoming), mode, issues);
  }
  const sections = sectionsOf(root);
  if (sections.length > MAX_TREE_BLOCKS) {
    if (mode === "strict") throw new z.ZodError([{ code: "custom", path: ["root"], message: `A page can have at most ${MAX_TREE_BLOCKS} blocks`, input: undefined }]);
    issues.push(`A page can have at most ${MAX_TREE_BLOCKS} blocks.`);
  }
  const content: PageContent = { version: 2, theme: theme ?? { ...FALLBACK_THEME }, seo: seo ?? { title: "", description: "" }, root, sections };
  // Pop-ups (W4's page-popups.ts): checked as a list when saving; when reading, each one that reads is kept.
  if (value.popups !== undefined) {
    if (mode === "strict") (content as Record<string, unknown>).popups = pagePopupsSchema.parse(value.popups);
    else {
      const { popups, dropped: lost } = readPagePopups(value.popups);
      if (popups.length) content.popups = popups;
      if (lost) issues.push(`${lost} pop-up${lost === 1 ? "" : "s"} couldn't be read and ${lost === 1 ? "was" : "were"} left out.`);
    }
  }
  for (const [key, schema, label] of [
    ["popup", popupSchema.nullable(), "pop-up"],
    ["headCode", trackingCodeSchema, "head code"],
    ["bodyCode", trackingCodeSchema, "body code"],
    ["customCss", customCssSchema, "custom CSS"],
  ] as const) {
    if (value[key] === undefined) continue;
    const r = (schema as z.ZodType<unknown>).safeParse(value[key]);
    if (r.success) (content as Record<string, unknown>)[key] = r.data;
    else if (mode === "strict") throw r.error;
    else issues.push(`The page's ${label} couldn't be read and was left out.`);
  }
  return { content, issues };
}

/** Content v2 of any page content: a v1 page becomes a tree of its sections (each a block), losing nothing. */
export function toTreeContent(content: PageContent): PageContent & { version: 2; root: PageNode[] } {
  if (content.version === 2 && content.root) return content as PageContent & { version: 2; root: PageNode[] };
  return { ...content, version: 2, root: content.sections.map((s) => nodeFromSection(s)), sections: content.sections };
}

/**
 * What a section page draws on its live page and in previews: the same content v2 tree the builder draws
 * (docs/FUNNELS.md "Same as the builder"). A v1 page (sections only) is drawn as the tree of its sections, as the builder
 * shows it, so each block has its `.n-<id>` class, the tree's style sheet and the page's custom CSS exactly as in the
 * editor. Website (HTML) pages are returned as they are.
 */
export const asBuilderContent = (content: PageContent): PageContent => (isHtmlPage(content) ? content : toTreeContent(content));

export { sectionFromNode };
