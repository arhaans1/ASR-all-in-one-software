// A page's theme tokens (docs/FUNNELS.md "Funnel theme"): the finer look of a page beyond the brand colour, light /
// dark and fonts, so funnel steps (pop-up form, watch page, booking page, thank-you page) can match a design such as a
// client's own HTML landing page. Browser-safe and without zod (published pages import it); page-schema.ts holds the
// schema that checks them before they're stored.

/** Colours are #rrggbb only, so the CSS built here can't carry anything else. */
const HEX6 = /^#[0-9a-f]{6}$/i;

export type PageTokens = {
  /** The page's background. */
  background?: string;
  /** Cards, the booking box and the pop-up form's box. */
  surface?: string;
  /** Body text. */
  text?: string;
  /** Headings. */
  heading?: string;
  /** Secondary text (subheadings, notes). */
  muted?: string;
  /** Lines and input borders. */
  border?: string;
  /** The brand colour's partner: buttons become a gradient from the brand colour to this. */
  accent2?: string;
  /** Text on buttons. */
  buttonText?: string;
  /** Corner radius of cards and boxes, px (0–40). */
  radius?: number;
  /** Corner radius of buttons and inputs, px (0–40; 40 is a pill). */
  buttonRadius?: number;
};

export const PAGE_TOKEN_COLORS = ["background", "surface", "text", "heading", "muted", "border", "accent2", "buttonText"] as const;
export const PAGE_TOKEN_SIZES = ["radius", "buttonRadius"] as const;

/** Only the valid tokens (anything else is dropped), or null when none are left. */
export function cleanPageTokens(raw: unknown): PageTokens | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const out: PageTokens = {};
  for (const k of PAGE_TOKEN_COLORS) {
    const v = r[k];
    if (typeof v === "string" && HEX6.test(v)) out[k] = v.toLowerCase();
  }
  for (const k of PAGE_TOKEN_SIZES) {
    const v = r[k];
    if (typeof v === "number" && Number.isFinite(v)) out[k] = Math.max(0, Math.min(40, Math.round(v)));
  }
  return Object.keys(out).length ? out : null;
}

/** The button's background: the brand colour, or a gradient to the partner colour. */
export function buttonBackground(primary: string, tokens: PageTokens | null | undefined): string {
  const p = HEX6.test(primary) ? primary : "#4f46e5";
  return tokens?.accent2 ? `linear-gradient(120deg, ${p}, ${tokens.accent2})` : p;
}

/** Corner radius in CSS: 40 means a pill. */
export function radiusCss(px: number): string {
  return px >= 40 ? "9999px" : `${px}px`;
}

/**
 * CSS custom properties for a page root from its tokens (empty without tokens, so untouched pages render exactly as
 * before). Sections, the booking widget, the locked video and forms read them with their old look as the fallback:
 * --page-bg, --page-text, --page-surface, --page-heading, --page-muted, --page-border, --btn-bg, --btn-text, --btn-r,
 * --card-r.
 */
export function pageTokenVars(primary: string, tokens: PageTokens | null | undefined): Record<string, string> {
  const t = cleanPageTokens(tokens);
  if (!t) return {};
  const v: Record<string, string> = {};
  if (t.background) v["--page-bg"] = t.background;
  if (t.text) v["--page-text"] = t.text;
  if (t.surface) v["--page-surface"] = t.surface;
  if (t.heading) v["--page-heading"] = t.heading;
  if (t.muted) v["--page-muted"] = t.muted;
  if (t.border) v["--page-border"] = t.border;
  if (t.accent2) v["--btn-bg"] = buttonBackground(primary, t);
  if (t.buttonText) {
    v["--btn-text"] = t.buttonText;
    v["--on-p"] = t.buttonText;
  }
  if (t.buttonRadius !== undefined) v["--btn-r"] = radiusCss(t.buttonRadius);
  if (t.radius !== undefined) v["--card-r"] = `${t.radius}px`;
  return v;
}

/** A dark colour (WCAG relative luminance below the midpoint), for choosing light text and inputs on it. */
export function isDarkHex(hex: string): boolean {
  if (!HEX6.test(hex)) return false;
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.18;
}
