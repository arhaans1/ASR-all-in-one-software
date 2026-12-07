import { z } from "zod";

/**
 * Browser-safe: a form's look (docs/FORMS.md "Design"). Stored in `forms.settings.theme`. Every value is checked here,
 * so the CSS built from it (formThemeCss) can't carry anything but colours, a font name, a radius and a shadow.
 *
 * - `preset`: light (default) or dark: the starting colours. Forms never follow the app's own dark mode.
 * - `matchPage`: take the page's look. On an outside page, forms.js reads the page's colours, font and main button and
 *   sends them with the pop-up or embed; on our own funnel pages, the page's theme. Colours set here still win.
 */

/** Curated Google fonts for the builder. Any Google font name works (MCP, templates); these are the quick picks. */
export const FORM_FONTS = [
  "Inter",
  "Poppins",
  "Montserrat",
  "DM Sans",
  "Plus Jakarta Sans",
  "Manrope",
  "Outfit",
  "Roboto",
  "Open Sans",
  "Lato",
  "Nunito",
  "Raleway",
  "Work Sans",
  "Rubik",
  "Mukta",
  "Hind",
  "Playfair Display",
  "Merriweather",
  "Lora",
  "Libre Baskerville",
] as const;

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
/** A Google font family name (also any installed font): letters, digits and spaces. */
const FONT_NAME = /^[A-Za-z][A-Za-z0-9 ]{0,39}$/;
/** Families that are never fetched from Google (built into the browser or generic). */
const SYSTEM_FONTS = new Set(
  ["sans-serif", "serif", "monospace", "system-ui", "ui-sans-serif", "ui-serif", "ui-monospace", "cursive", "fantasy", "arial", "helvetica", "helvetica neue", "times", "times new roman", "georgia", "verdana", "tahoma", "trebuchet ms", "segoe ui", "-apple-system", "blinkmacsystemfont", "roboto flex", "apple color emoji", "segoe ui emoji", "inherit"].map((s) => s.toLowerCase()),
);

/** One font family name (a Google font, or a system font like Georgia): letters, digits and spaces, 40 characters at most. */
export function isFontName(v: unknown): v is string {
  return typeof v === "string" && FONT_NAME.test(v);
}

export function isThemeColor(v: unknown): v is string {
  return typeof v === "string" && (HEX.test(v) || v === "transparent");
}

const color = z
  .string()
  .trim()
  .toLowerCase()
  .refine(isThemeColor, "Use a colour like #1f2937 (or transparent)");

const RGB = String.raw`rgba?\(\s*\d{1,3}(?:\.\d+)?\s*,\s*\d{1,3}(?:\.\d+)?\s*,\s*\d{1,3}(?:\.\d+)?\s*(?:,\s*(?:0|1|0?\.\d+)\s*)?\)`;
const SHADOW_COLOR = String.raw`(?:${RGB}|#[0-9a-f]{3,8})`;
const LEN = String.raw`-?\d{1,3}(?:\.\d+)?(?:px)?`;
const SHADOW_PART = new RegExp(String.raw`^(?:inset\s+)?(?:${SHADOW_COLOR}\s+)?${LEN}\s+${LEN}(?:\s+${LEN}){0,2}(?:\s+${SHADOW_COLOR})?(?:\s+inset)?$`, "i");

/** A CSS box-shadow made only of lengths and colours (up to 3 layers), "none", or null when it's anything else. */
export function cleanShadow(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim().replace(/\s+/g, " ");
  if (!s || s.length > 240) return null;
  if (s === "none") return "none";
  // Split on commas outside rgb(...).
  const parts: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of s) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (depth < 0) return null;
    if (ch === "," && depth === 0) {
      parts.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  parts.push(cur.trim());
  if (depth !== 0 || parts.length > 3 || !parts.every((p) => SHADOW_PART.test(p))) return null;
  return parts.join(", ");
}

/** A font: a family name (fetched from Google Fonts unless it's a system font), or a short family list from a page. */
export function cleanFont(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const families = v
    .split(",")
    .map((f) => f.trim().replace(/^["']|["']$/g, "").trim())
    .filter(Boolean)
    .slice(0, 4);
  if (!families.length || !families.every((f) => FONT_NAME.test(f) || SYSTEM_FONTS.has(f.toLowerCase()))) return null;
  return families.join(", ");
}

/** The family to fetch from Google Fonts for a font value, or null (system fonts and generic names aren't fetched). */
export function googleFontFamily(font: string | null | undefined): string | null {
  const first = font?.split(",")[0]?.trim();
  if (!first || SYSTEM_FONTS.has(first.toLowerCase()) || !FONT_NAME.test(first)) return null;
  return first;
}

export function googleFontHref(family: string): string {
  return `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family).replace(/%20/g, "+")}:wght@400;500;600;700&display=swap`;
}

/** CSS for a font value: quoted families plus a generic fallback. */
export function fontStack(font: string): string {
  const families = font.split(",").map((f) => f.trim());
  const serif = /serif|playfair|merriweather|lora|baskerville|georgia|times/i.test(families[0] ?? "") && !/sans/i.test(families[0] ?? "");
  const quoted = families.map((f) => (SYSTEM_FONTS.has(f.toLowerCase()) ? f : `"${f}"`));
  if (!families.some((f) => /^(sans-serif|serif|monospace|system-ui)$/i.test(f))) quoted.push(serif ? "serif" : "sans-serif");
  return quoted.join(", ");
}

const shadow = z.string().transform((v, ctx) => cleanShadow(v) ?? (ctx.addIssue({ code: "custom", message: "Use a shadow like 0 4px 12px #00000033, or none" }), z.NEVER));
const font = z.string().transform((v, ctx) => (v.trim() === "" ? "" : (cleanFont(v) ?? (ctx.addIssue({ code: "custom", message: "Use a Google font name like Poppins" }), z.NEVER))));

/** Each setting, strict (AI tools and templates get a clear error for a bad value). */
const THEME_FIELDS = {
  preset: z.enum(["light", "dark"]),
  matchPage: z.boolean(),
  /** Behind the form: the hosted page, a pop-up's box, an embed's frame. */
  background: color,
  /** The form's own card (padding and rounded corners when set). */
  card: color,
  /** Labels and text. */
  text: color,
  inputBg: color,
  inputBorder: color,
  inputText: color,
  buttonBg: color,
  buttonText: color,
  buttonBorder: color,
  /** "none", or a box-shadow of lengths and colours. */
  buttonShadow: shadow,
  /** A Google font name ("Poppins"); empty for the default font. */
  font,
  /** Corner radius in px for inputs and the button (0–40). */
  radius: z.number().int().min(0).max(40),
};

/** A theme as an AI tool, template or the builder writes it: every key optional, bad values rejected with a message. */
export const formThemeInputSchema = z.object(THEME_FIELDS).partial();

/** As stored: a bad value (an older or hand-edited theme) is dropped instead of breaking the form. */
export const formThemeSchema = z.object({
  preset: THEME_FIELDS.preset.catch("light").default("light"),
  matchPage: THEME_FIELDS.matchPage.catch(false).default(false),
  background: color.optional().catch(undefined),
  card: color.optional().catch(undefined),
  text: color.optional().catch(undefined),
  inputBg: color.optional().catch(undefined),
  inputBorder: color.optional().catch(undefined),
  inputText: color.optional().catch(undefined),
  buttonBg: color.optional().catch(undefined),
  buttonText: color.optional().catch(undefined),
  buttonBorder: color.optional().catch(undefined),
  buttonShadow: shadow.optional().catch(undefined),
  font: font.optional().catch(undefined),
  radius: THEME_FIELDS.radius.optional().catch(undefined),
});
export type FormTheme = z.infer<typeof formThemeSchema>;
export type FormThemeInput = z.infer<typeof formThemeInputSchema>;
export const DEFAULT_FORM_THEME: FormTheme = { preset: "light", matchPage: false };

/** A stored theme with changes applied (MCP update_form): keys set to null are cleared. */
export function mergeFormTheme(current: Partial<FormTheme> | null | undefined, changes: Record<string, unknown>): FormTheme {
  const next: Record<string, unknown> = { ...(current ?? {}) };
  for (const [k, v] of Object.entries(changes)) {
    if (!(k in THEME_FIELDS)) continue;
    if (v === null) delete next[k];
    else next[k] = v;
  }
  return formThemeSchema.parse(next);
}

/** The look of a page around the form (forms.js on an outside page, or our funnel page's theme). Every field optional. */
export type PageLook = {
  background?: string;
  text?: string;
  font?: string;
  buttonBg?: string;
  buttonText?: string;
  buttonBorder?: string;
  buttonShadow?: string;
  radius?: number;
  dark?: boolean;
};

/** What forms.js sends in `asr_style` (short keys, base64url JSON). Anything that doesn't check out is dropped. */
export function decodePageLook(raw: string | null | undefined): PageLook {
  if (!raw || raw.length > 3000) return {};
  let o: unknown;
  try {
    const bin = atob(raw.replace(/-/g, "+").replace(/_/g, "/"));
    o = JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
  } catch {
    return {};
  }
  if (!o || typeof o !== "object") return {};
  const r = o as Record<string, unknown>;
  const c = (v: unknown) => (typeof v === "string" && isThemeColor(v.toLowerCase()) ? v.toLowerCase() : undefined);
  const look: PageLook = {};
  if (c(r.bg)) look.background = c(r.bg);
  if (c(r.tx)) look.text = c(r.tx);
  const font = cleanFont(r.ff);
  if (font) look.font = font;
  if (c(r.bb)) look.buttonBg = c(r.bb);
  if (c(r.bt)) look.buttonText = c(r.bt);
  if (c(r.bc) && typeof r.bw === "number" && r.bw > 0 && r.bw <= 8) look.buttonBorder = c(r.bc);
  const sh = cleanShadow(r.sh);
  if (sh) look.buttonShadow = sh;
  if (typeof r.r === "number" && Number.isFinite(r.r)) look.radius = Math.max(0, Math.min(40, Math.round(r.r)));
  if (look.background) look.dark = isDark(look.background);
  return look;
}

/** The concrete look a form renders with. */
export type ResolvedFormTheme = {
  dark: boolean;
  /** Behind the form (pop-up box, embed frame, hosted page). */
  background: string;
  /** The card around the fields; "transparent" for none. */
  card: string;
  text: string;
  inputBg: string;
  inputBorder: string;
  inputText: string;
  buttonBg: string;
  buttonText: string;
  buttonBorder: string | null;
  buttonShadow: string | null;
  font: string | null;
  radius: number | null;
};

function rgbOf(hex: string): [number, number, number] | null {
  if (!HEX.test(hex)) return null;
  let h = hex.slice(1);
  if (h.length <= 4) h = [...h].map((x) => x + x).join("");
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

/** Relative luminance below the midpoint (WCAG formula). Transparent counts as light. */
export function isDark(color: string): boolean {
  const rgb = rgbOf(color);
  if (!rgb) return false;
  const [r, g, b] = rgb.map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.18;
}

/** Readable text for a background colour. */
export function textOn(color: string): string {
  return isDark(color) ? "#ffffff" : "#0b0b10";
}

/**
 * The colours a form shows with: the preset, then the page's look (when "Match page" is on), then the form's own
 * colours. `primary` is the form's (or brand's) main colour, the default button colour.
 */
export function resolveFormTheme(theme: Partial<FormTheme> | null | undefined, primary: string, page?: PageLook | null): ResolvedFormTheme {
  const t = theme ?? {};
  const look = t.matchPage && page ? page : {};
  const dark = t.preset === "dark" || !!look.dark;
  const base = dark
    ? { background: "#0b0b10", text: "#f4f4f5", inputBg: "#18181b", inputBorder: "#ffffff2e", inputText: "#f4f4f5" }
    : { background: "#ffffff", text: "#0b0b10", inputBg: "#ffffffe6", inputBorder: "#0b0b1026", inputText: "#0b0b10" };
  const background = t.background ?? look.background ?? base.background;
  const pageDark = background !== "transparent" && isDark(background);
  const text = t.text ?? look.text ?? (background === "transparent" ? base.text : pageDark ? "#f4f4f5" : dark ? base.text : "#0b0b10");
  const darkInputs = t.inputBg ? isDark(t.inputBg) : dark || pageDark;
  const inputBg = t.inputBg ?? (darkInputs ? "#18181b" : base.inputBg);
  const buttonBg = t.buttonBg ?? look.buttonBg ?? primary;
  return {
    dark: dark || pageDark,
    background,
    card: t.card ?? "transparent",
    text,
    inputBg,
    inputBorder: t.inputBorder ?? (darkInputs ? "#ffffff2e" : "#0b0b1026"),
    inputText: t.inputText ?? (darkInputs ? "#f4f4f5" : "#0b0b10"),
    buttonBg,
    buttonText: t.buttonText ?? (t.buttonBg ? textOn(buttonBg) : (look.buttonText ?? textOn(buttonBg))),
    buttonBorder: t.buttonBorder ?? look.buttonBorder ?? null,
    buttonShadow: t.buttonShadow ?? look.buttonShadow ?? null,
    font: t.font ? t.font : (look.font ?? null),
    radius: t.radius ?? look.radius ?? null,
  };
}

/** True when a form has any look of its own (otherwise it renders exactly as before themes existed). */
export function hasFormTheme(theme: Partial<FormTheme> | null | undefined): boolean {
  if (!theme) return false;
  return theme.preset === "dark" || !!theme.matchPage || Object.entries(theme).some(([k, v]) => k !== "preset" && k !== "matchPage" && v !== undefined && v !== "");
}

/**
 * The form's look as CSS scoped to the form (`:where()` keeps it as weak as one class, so the form's custom CSS, which
 * comes after it, still wins). Values come from resolveFormTheme, so they're only checked colours, fonts and numbers.
 */
export function formThemeCss(formId: string, r: ResolvedFormTheme): string {
  if (!/^[0-9a-f-]{36}$/i.test(formId)) return "";
  const root = `:where(.asr-form[data-form-id="${formId}"])`;
  const radius = r.radius === null ? "" : `border-radius:${r.radius}px;`;
  const lines = [
    `${root}{color:${r.text};${r.font ? `font-family:${fontStack(r.font)};` : ""}${r.card !== "transparent" ? `background:${r.card};padding:24px;border-radius:${r.radius === null ? 20 : Math.min(48, r.radius + 8)}px;` : ""}}`,
    `${root} .asr-input{background-color:${r.inputBg};border-color:${r.inputBorder};color:${r.inputText};${radius}}`,
    `${root} .asr-input::placeholder{color:${r.inputText};opacity:.45}`,
    `${root} .asr-input option{color:#0b0b10;background:#fff}`,
    `${root} .asr-back{${radius}border-color:${r.inputBorder}}`,
  ];
  return lines.join("\n");
}

/** Inline style for the submit / next button. */
export function formButtonStyle(r: ResolvedFormTheme): Record<string, string> {
  const s: Record<string, string> = { backgroundColor: r.buttonBg, color: r.buttonText };
  if (r.buttonBorder) s.border = `2px solid ${r.buttonBorder}`;
  if (r.buttonShadow) s.boxShadow = r.buttonShadow;
  if (r.radius !== null) s.borderRadius = `${r.radius}px`;
  return s;
}
