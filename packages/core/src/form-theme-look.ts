import { cleanFont, fontStack } from "./fonts";
import type { FormTheme } from "./form-theme";

/**
 * Browser-safe and free of zod: resolving a form's look and the CSS for it (docs/FORMS.md "Design"). The stored theme's
 * schema is in form-theme.ts, which re-exports everything here. The light form page (/cdn/form) ships this file.
 */

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;

export function isThemeColor(v: unknown): v is string {
  return typeof v === "string" && (HEX.test(v) || v === "transparent");
}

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

/** The look of a page around the form (forms.js on an outside page, or our funnel page's theme). Every field optional. */
export type PageLook = {
  background?: string;
  text?: string;
  font?: string;
  buttonBg?: string;
  buttonText?: string;
  buttonBorder?: string;
  buttonGradient?: string;
  buttonShadow?: string;
  headingFont?: string;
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
  /** Second button colour (a gradient from buttonBg), or null for a plain button. */
  buttonGradient: string | null;
  buttonShadow: string | null;
  font: string | null;
  headingFont: string | null;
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
    buttonGradient: t.buttonGradient ?? (t.buttonBg ? null : (look.buttonGradient ?? null)),
    buttonShadow: t.buttonShadow ?? look.buttonShadow ?? null,
    font: t.font ? t.font : (look.font ?? null),
    headingFont: t.headingFont ? t.headingFont : (look.headingFont ?? null),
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
    ...(r.headingFont ? [`${root} :is(h1,h2,h3,legend){font-family:${fontStack(r.headingFont)}}`] : []),
  ];
  return lines.join("\n");
}

/** Inline style for the submit / next button. */
export function formButtonStyle(r: ResolvedFormTheme): Record<string, string> {
  const s: Record<string, string> = { backgroundColor: r.buttonBg, color: r.buttonText };
  if (r.buttonGradient && r.buttonBg !== "transparent") s.backgroundImage = `linear-gradient(120deg, ${r.buttonBg}, ${r.buttonGradient})`;
  if (r.buttonBorder) s.border = `2px solid ${r.buttonBorder}`;
  if (r.buttonShadow) s.boxShadow = r.buttonShadow;
  if (r.radius !== null) s.borderRadius = `${r.radius}px`;
  return s;
}
