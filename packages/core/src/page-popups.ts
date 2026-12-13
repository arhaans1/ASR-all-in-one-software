import { z } from "zod";
import { cleanPopupImage } from "./popup-header";
import { MAIN_POPUP_ID, toLegacyPopup, type LegacyPopup } from "./page-popup-links";

export * from "./page-popup-links";

/**
 * A page's pop-ups (docs/FUNNELS.md "Pop-ups"): any number of them per page, each a form, a booking calendar, a
 * product's order form (or a short message with a button) that opens from buttons and links, and optionally by itself
 * (after some seconds, after scrolling, or on exit intent), with its own header, how often, size and position.
 *
 * Stored on the page content as `popups` (v1 section pages and v2 tree pages alike). The page's first pop-up, the one
 * plain "#popup" links open, stays in the old single `popup` field on v1 pages, so everything that reads it (funnel
 * templates, set_page_popup, older pages) keeps working: `pagePopups` reads both as one list (that one with the id
 * "main") and `withPagePopups` writes a list back the same way. v2 pages keep them all in `popups` (`upgradePopups`).
 *
 * Buttons and links open a pop-up with `popupHref(id)`: "#popup" for "main", "#popup:<id>" for the others. Ids are
 * "pp-" and letters, never a form id, so the forms script (which opens "#popup:<form id>") leaves them to the page.
 *
 * Browser-safe: no database, used by the page renderer, the editor and the server.
 */

export const MAX_PAGE_POPUPS = 10;
export const POPUP_TRIGGERS = ["click", "delay", "scroll", "exit"] as const;
export const POPUP_FREQUENCIES = ["visit", "week", "always"] as const;
export const POPUP_SIZES = ["sm", "md", "lg"] as const;
export const POPUP_POSITIONS = ["center", "bottom_right", "bottom_left"] as const;
export type PopupTrigger = (typeof POPUP_TRIGGERS)[number];
export type PopupFrequency = (typeof POPUP_FREQUENCIES)[number];
export type PopupSize = (typeof POPUP_SIZES)[number];
export type PopupPosition = (typeof POPUP_POSITIONS)[number];

export const POPUP_TRIGGER_LABELS: Record<PopupTrigger, string> = {
  click: "Only when a button or link is clicked",
  delay: "After some seconds on the page",
  scroll: "After scrolling down the page",
  exit: "When they're about to leave (computers)",
};
export const POPUP_FREQUENCY_LABELS: Record<PopupFrequency, string> = { visit: "Once per visit", week: "Once a week", always: "Every time the page opens" };
export const POPUP_SIZE_LABELS: Record<PopupSize, string> = { sm: "Small", md: "Medium", lg: "Large" };
export const POPUP_POSITION_LABELS: Record<PopupPosition, string> = { center: "Centre of the screen", bottom_right: "Bottom right corner", bottom_left: "Bottom left corner" };

export const popupIdSchema = z.string().regex(/^(main|pp-[a-z0-9]{4,20})$/, "Pop-up ids are \"main\" or \"pp-\" and 4 to 20 lowercase letters or digits");

const optionalText = (max: number) => z.string().max(max).nullable().optional();
const imageLink = z
  .string()
  .max(1000)
  .refine((v) => v.trim() === "" || cleanPopupImage(v) !== null, "Use an https:// image link")
  .nullable()
  .optional();

/** A pop-up without a form: a heading, some text, an image and a button (e.g. "Before you go…" with a link). */
export const popupMessageSchema = z.object({
  heading: optionalText(200),
  body: optionalText(2000),
  imageUrl: imageLink,
  ctaLabel: optionalText(80),
  ctaHref: optionalText(1000),
});
export type PopupMessage = z.infer<typeof popupMessageSchema>;

export const pagePopupSchema = z.object({
  id: popupIdSchema,
  /** For the people editing the page ("Exit offer", "Apply now"); visitors never see it. */
  name: z.string().trim().min(1, "Name the pop-up").max(80),
  /** The form it shows (one of the account's forms); null: a message pop-up (`message`). */
  formId: z.uuid().nullable(),
  /** The booking calendar it shows instead of a form (one of the account's calendars): a "Book a call" pop-up. */
  calendarId: z.uuid().nullable().optional(),
  /** The product whose order form (checkout) it shows instead: a "Buy now" pop-up. */
  productId: z.uuid().nullable().optional(),
  message: popupMessageSchema.nullable().optional(),
  /** The header above the form (docs/FORMS.md "Pop-up header"); empty ones fall back to the form's own. */
  heading: optionalText(200),
  subheading: optionalText(500),
  image: imageLink,
  kicker: optionalText(120),
  price: optionalText(40),
  offer: optionalText(160),
  /** Opening by itself; buttons and links open it any time. */
  trigger: z.enum(POPUP_TRIGGERS).default("click"),
  delaySeconds: z.number().int().min(1).max(300).optional(),
  scrollPercent: z.number().int().min(10).max(100).optional(),
  /** How often it opens by itself; never again on a browser that sent its form. */
  frequency: z.enum(POPUP_FREQUENCIES).default("visit"),
  /** Computers only: phones always get a sheet from the bottom. */
  size: z.enum(POPUP_SIZES).default("md"),
  position: z.enum(POPUP_POSITIONS).default("center"),
});
export type PagePopupEntry = z.infer<typeof pagePopupSchema>;
export type PagePopupInput = z.input<typeof pagePopupSchema>;

/** The `popups` field on page content: unique ids, a form or a message on each, "main" only on v2 pages. */
export const pagePopupsSchema = z
  .array(pagePopupSchema)
  .max(MAX_PAGE_POPUPS, `Up to ${MAX_PAGE_POPUPS} pop-ups on a page`)
  .superRefine((list, ctx) => {
    const seen = new Set<string>();
    list.forEach((p, i) => {
      if (seen.has(p.id)) ctx.addIssue({ code: "custom", message: "Two pop-ups have the same id", path: [i, "id"] });
      seen.add(p.id);
      if ([p.formId, p.calendarId, p.productId].filter(Boolean).length > 1) ctx.addIssue({ code: "custom", message: `"${p.name}": show one form, calendar or order form, not more`, path: [i] });
      if (!p.formId && !p.calendarId && !p.productId && !p.message?.heading && !p.message?.body) ctx.addIssue({ code: "custom", message: `"${p.name}": choose a form, a calendar or an order form, or write a heading or text`, path: [i] });
    });
  });

type WithPopups = { popup?: LegacyPopup | null; popups?: PagePopupEntry[] | null };

/** Adds a pop-up or replaces the one with the same id. */
export function upsertPopup(list: PagePopupEntry[], popup: PagePopupInput): PagePopupEntry[] {
  const p = pagePopupSchema.parse(popup);
  const i = list.findIndex((x) => x.id === p.id);
  return i >= 0 ? list.map((x, j) => (j === i ? p : x)) : [...list, p];
}

/**
 * A v1 page's content with these pop-ups: "main" goes back to `popup` (none: `popup` null), the rest to `popups`.
 * Checked (ids, limits, a form or a message on each); throws a ZodError.
 */
export function withPagePopups<T extends WithPopups>(content: T, list: PagePopupInput[]): T {
  const parsed = pagePopupsSchema.parse(list);
  const main = parsed.find((p) => p.id === MAIN_POPUP_ID);
  if (main && !main.formId) throw new z.ZodError([{ code: "custom", message: 'The main pop-up (the one "#popup" opens) needs a form', path: ["popups"], input: list }]);
  const rest = parsed.filter((p) => p.id !== MAIN_POPUP_ID);
  const next = { ...content, popup: main ? toLegacyPopup(main) : null } as T;
  if (rest.length) next.popups = rest;
  else delete next.popups;
  return next;
}
