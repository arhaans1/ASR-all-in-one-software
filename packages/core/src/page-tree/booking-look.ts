// The booking calendar block's own look (docs/FUNNELS.md "Booking calendar look"): its scrollbar, time buttons, days,
// card, lines, fonts, step indicator and buttons. Zod-free, so the page tree's style sheet (style.ts) and the booking
// widget can both use it. The widget draws its theme-matched defaults in its own cascade layer (BOOKING_BASE_CSS), from
// CSS variables; a block's `look` sets those variables (and a few plain rules) on the block's own class, so the builder,
// previews and the live page draw exactly the same thing, and the page's custom CSS still wins over all of it.

/** What `look` holds. Colours: #rrggbb, #rrggbbaa, "transparent" or "brand"; sizes in px. Every key optional. */
export type BookingLook = {
  /** The calendar's colour (selected day, buttons, focus rings, scrollbar); default the page's brand colour. */
  accent?: string;
  /** Text in the calendar, secondary text, and its lines (panel dividers, input and time borders). */
  textColor?: string;
  mutedColor?: string;
  lineColor?: string;
  /** A font name (the page's fonts load; others fall back to the page's font). */
  fontFamily?: string;
  /** The card around the calendar. */
  cardBackground?: string;
  cardBorderColor?: string;
  cardBorderWidth?: number;
  cardRadius?: number;
  cardShadow?: "none" | "sm" | "md" | "lg" | "xl";
  cardPadding?: number;
  /** Days that have open times, and the chosen day. */
  dayBackground?: string;
  dayText?: string;
  dayRadius?: number;
  selectedDayBackground?: string;
  selectedDayText?: string;
  /** The time buttons. */
  slotBackground?: string;
  slotText?: string;
  slotBorderColor?: string;
  slotBorderWidth?: number;
  slotRadius?: number;
  slotHoverBackground?: string;
  slotHoverText?: string;
  slotHoverBorderColor?: string;
  /** How tall the list of times may get on wide screens before it scrolls (default 336). */
  timesMaxHeight?: number;
  /** The time list's scrollbar: width (0 hides it), thumb, thumb on hover, track and corner radius. */
  scrollbarWidth?: number;
  scrollbarThumb?: string;
  scrollbarThumbHover?: string;
  scrollbarTrack?: string;
  scrollbarRadius?: number;
  /** "Date & time › Your details › Confirmed": shown (default) or not, and its colours. */
  showSteps?: boolean;
  stepBackground?: string;
  stepText?: string;
  stepLineColor?: string;
  /** Confirm / Join / Move buttons and the inputs. */
  buttonBackground?: string;
  buttonText?: string;
  buttonRadius?: number;
  inputBackground?: string;
};

export const BOOKING_LOOK_COLORS = [
  "accent",
  "textColor",
  "mutedColor",
  "lineColor",
  "cardBackground",
  "cardBorderColor",
  "dayBackground",
  "dayText",
  "selectedDayBackground",
  "selectedDayText",
  "slotBackground",
  "slotText",
  "slotBorderColor",
  "slotHoverBackground",
  "slotHoverText",
  "slotHoverBorderColor",
  "scrollbarThumb",
  "scrollbarThumbHover",
  "scrollbarTrack",
  "stepBackground",
  "stepText",
  "stepLineColor",
  "buttonBackground",
  "buttonText",
  "inputBackground",
] as const satisfies readonly (keyof BookingLook)[];

/** Sizes in px: [min, max]. */
export const BOOKING_LOOK_SIZES = {
  cardBorderWidth: [0, 12],
  cardRadius: [0, 64],
  cardPadding: [0, 96],
  dayRadius: [0, 999],
  slotBorderWidth: [0, 8],
  slotRadius: [0, 999],
  timesMaxHeight: [120, 1200],
  scrollbarWidth: [0, 24],
  scrollbarRadius: [0, 999],
  buttonRadius: [0, 999],
} as const satisfies Partial<Record<keyof BookingLook, readonly [number, number]>>;

export const BOOKING_CARD_SHADOWS = ["none", "sm", "md", "lg", "xl"] as const;

const HEX = /^#[0-9a-f]{6}([0-9a-f]{2})?$/i;
const FONT = /^[A-Za-z0-9 ]{1,40}$/;
const SHADOWS: Record<string, string> = {
  none: "none",
  sm: "0 1px 2px rgba(0,0,0,.08)",
  md: "0 4px 12px rgba(0,0,0,.1)",
  lg: "0 12px 28px rgba(0,0,0,.14)",
  xl: "0 24px 56px rgba(0,0,0,.2)",
};

const colorOf = (v: unknown): string | null => (typeof v !== "string" ? null : v === "brand" ? "var(--p)" : v === "transparent" ? "transparent" : HEX.test(v) ? v : null);
const px = (look: Record<string, unknown>, k: keyof typeof BOOKING_LOOK_SIZES): string | null => {
  const v = look[k];
  const [min, max] = BOOKING_LOOK_SIZES[k];
  return typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? `${Math.round(v * 100) / 100}px` : null;
};

/** Declarations by selector suffix ("" is the block's own class), as the page tree's style sheet writes them. */
export type BookingLookRules = Record<string, Record<string, string>>;

/**
 * A booking block's look as CSS for the block's class: variables the widget's defaults read, and plain rules for the
 * card around it. Only what's set; every value checked again here (colours, numbers in range, font names).
 */
export function bookingLookRules(raw: unknown): BookingLookRules {
  const rules: BookingLookRules = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return rules;
  const look = raw as Record<string, unknown>;
  const set = (sel: string, prop: string, value: string | null) => {
    if (value !== null) (rules[sel] ??= {})[prop] = value;
  };
  const c = (k: (typeof BOOKING_LOOK_COLORS)[number]) => colorOf(look[k]);
  // Variables on the block: the widget's defaults (BOOKING_BASE_CSS) read them.
  set("", "--bk-accent", c("accent"));
  set("", "--bk-day-bg", c("dayBackground"));
  set("", "--bk-day-text", c("dayText"));
  set("", "--bk-day-r", px(look, "dayRadius"));
  set("", "--bk-day-on-bg", c("selectedDayBackground"));
  if (c("selectedDayBackground")) set("", "--bk-day-on-img", "none");
  set("", "--bk-day-on-text", c("selectedDayText"));
  set("", "--bk-slot-bg", c("slotBackground"));
  set("", "--bk-slot-text", c("slotText"));
  set("", "--bk-slot-bc", c("slotBorderColor"));
  set("", "--bk-slot-bw", px(look, "slotBorderWidth"));
  set("", "--bk-slot-r", px(look, "slotRadius"));
  set("", "--bk-slot-hover-bg", c("slotHoverBackground"));
  set("", "--bk-slot-hover-text", c("slotHoverText"));
  set("", "--bk-slot-hover-bc", c("slotHoverBorderColor"));
  set("", "--bk-times-h", px(look, "timesMaxHeight"));
  const sbw = px(look, "scrollbarWidth");
  set("", "--bk-sb-w", sbw);
  if (sbw !== null) set("", "--bk-sb-fx", sbw === "0px" ? "none" : Number.parseFloat(sbw) >= 10 ? "auto" : "thin");
  set("", "--bk-sb-thumb", c("scrollbarThumb"));
  set("", "--bk-sb-thumb-h", c("scrollbarThumbHover"));
  set("", "--bk-sb-track", c("scrollbarTrack"));
  set("", "--bk-sb-r", px(look, "scrollbarRadius"));
  set("", "--bk-step-bg", c("stepBackground"));
  set("", "--bk-step-text", c("stepText"));
  set("", "--bk-step-line", c("stepLineColor"));
  set("", "--bk-btn-bg", c("buttonBackground"));
  if (c("buttonBackground")) set("", "--bk-btn-img", "none");
  set("", "--bk-btn-text", c("buttonText"));
  set("", "--bk-btn-r", px(look, "buttonRadius"));
  set("", "--bk-input", c("inputBackground"));
  // The calendar's text, lines and font.
  set(" .asr-bk", "color", c("textColor"));
  set(" .asr-bk", "--page-muted", c("mutedColor"));
  set(" .asr-bk", "--page-border", c("lineColor"));
  set(" .asr-bk", "font-family", typeof look.fontFamily === "string" && FONT.test(look.fontFamily.trim()) ? `"${look.fontFamily.trim()}", var(--page-font, inherit)` : null);
  if (look.showSteps === false) set(" .asr-bk-steps", "display", "none");
  // The card around it.
  set(" .asr-bk-card", "background", c("cardBackground"));
  const bw = px(look, "cardBorderWidth");
  const bc = c("cardBorderColor");
  if (bw !== null || bc !== null) set(" .asr-bk-card", "border", `${bw ?? "1px"} solid ${bc ?? "color-mix(in srgb,currentColor 12%,transparent)"}`);
  set(" .asr-bk-card", "border-radius", px(look, "cardRadius"));
  set(" .asr-bk-card", "padding", px(look, "cardPadding"));
  set(" .asr-bk-card", "box-shadow", typeof look.cardShadow === "string" ? (SHADOWS[look.cardShadow] ?? null) : null);
  return rules;
}

/** The thumb when nothing sets it: the calendar's colour, see-through, on a clear track. */
const THUMB = "var(--bk-sb-thumb,color-mix(in srgb,var(--bp) 55%,transparent))";

/**
 * The booking widget's defaults, matched to the page's theme (brand colour, lines, button corners), in their own
 * cascade layer: after Tailwind's, so they win over its utilities, and below every unlayered rule, so the block's look
 * (the page tree's style sheet) and the page's own custom CSS always win. Parts have stable classes for custom CSS:
 * .asr-bk (the calendar), .asr-bk-card, .asr-bk-info, .asr-bk-steps, .asr-bk-step, .asr-bk-month, .asr-bk-day,
 * .asr-bk-times, .asr-bk-slot, .asr-bk-form, .asr-bk-input, .asr-bk-btn, .asr-bk-done, .asr-bk-tz.
 *
 * Scrollbars: thin and rounded in the calendar's colour on a clear track, never the browser's grey one. Chrome and
 * Safari draw them from ::-webkit-scrollbar (which lets the width, corners and hover be chosen); Firefox, which has no
 * ::-webkit-scrollbar, from scrollbar-width / scrollbar-color. (Chrome ignores ::-webkit-scrollbar on an element whose
 * scrollbar-width or scrollbar-color is set, so those are only set where ::-webkit-scrollbar isn't supported.)
 */
export const BOOKING_BASE_CSS =
  "@layer asr-bk{" +
  ".asr-bk{--bp:var(--bk-accent,var(--bk-color,#4f46e5));--brand:var(--bp)}" +
  ".asr-bk-scroll{overscroll-behavior:contain}" +
  ".asr-bk-scroll::-webkit-scrollbar{width:var(--bk-sb-w,6px);height:var(--bk-sb-w,6px)}" +
  ".asr-bk-scroll::-webkit-scrollbar-track{background:var(--bk-sb-track,transparent);border-radius:var(--bk-sb-r,999px)}" +
  `.asr-bk-scroll::-webkit-scrollbar-thumb{background-color:${THUMB};border-radius:var(--bk-sb-r,999px)}` +
  ".asr-bk-scroll::-webkit-scrollbar-thumb:hover{background-color:var(--bk-sb-thumb-h,var(--bp))}" +
  ".asr-bk-scroll::-webkit-scrollbar-corner{background:transparent}" +
  `@supports not selector(::-webkit-scrollbar){.asr-bk-scroll{scrollbar-width:var(--bk-sb-fx,thin);scrollbar-color:${THUMB} var(--bk-sb-track,transparent)}}` +
  ".asr-bk-slot{min-height:2.75rem;padding:.5rem;font-size:.875rem;line-height:1.25rem;font-weight:600;border:var(--bk-slot-bw,1px) solid var(--bk-slot-bc,var(--page-border,color-mix(in srgb,currentColor 12%,transparent)));border-radius:var(--bk-slot-r,min(var(--btn-r,.75rem),.875rem));background-color:var(--bk-slot-bg,transparent);color:var(--bk-slot-text,var(--p-text,currentColor));transition:color .15s,background-color .15s,border-color .15s}" +
  ".asr-bk-slot:hover{border-color:var(--bk-slot-hover-bc,var(--bp));background-color:var(--bk-slot-hover-bg,var(--bk-slot-bg,transparent));color:var(--bk-slot-hover-text,var(--bk-slot-text,var(--p-text,currentColor)))}" +
  ".asr-bk-slot:focus-visible{outline:2px solid var(--bp);outline-offset:2px}" +
  ".asr-bk-day{border-radius:var(--bk-day-r,9999px);background-color:var(--bk-day-bg,color-mix(in srgb,var(--bp) 12%,transparent));color:var(--bk-day-text,var(--p-text,currentColor));font-weight:600;transition:box-shadow .15s}" +
  ".asr-bk-day:hover{box-shadow:0 0 0 2px color-mix(in srgb,var(--bp) 40%,transparent)}" +
  ".asr-bk-day[aria-pressed=true]{background-color:var(--bk-day-on-bg,var(--bp));background-image:var(--bk-day-on-img,var(--btn-bg,none));color:var(--bk-day-on-text,var(--btn-text,#fff));box-shadow:none}" +
  ".asr-bk-step-n{background-color:transparent;box-shadow:inset 0 0 0 1px color-mix(in srgb,currentColor 30%,transparent)}" +
  ".asr-bk-step-on .asr-bk-step-n{background-color:var(--bk-step-bg,var(--bp));color:var(--bk-step-text,var(--btn-text,#fff));box-shadow:none}" +
  ".asr-bk-step-line{background-color:var(--bk-step-line,color-mix(in srgb,currentColor 20%,transparent))}" +
  ".asr-bk-btn{background-color:var(--bk-btn-bg,var(--bp));background-image:var(--bk-btn-img,var(--btn-bg,none));color:var(--bk-btn-text,var(--btn-text,#fff));border-radius:var(--bk-btn-r,var(--btn-r,.75rem))}" +
  ".asr-bk-input{background-color:var(--bk-input,var(--bk-input-d,#fff))}" +
  "}";
