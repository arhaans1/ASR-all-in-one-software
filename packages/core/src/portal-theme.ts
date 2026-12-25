/**
 * The member portal's one custom theme (docs/PORTAL-THEME.md): colours, background, corner radius and font, four
 * presets, a contrast check, and the CSS variables the portal is drawn with. No zod and no database here, so the
 * Branding form and the portal can import it (portal-theme-store.ts reads and saves it).
 *
 * There is one theme per portal and no light/dark switch: a dark theme is simply a theme with dark colours.
 */
import { fontStack, googleFontHref } from "./fonts";
import { contrastRatio, HEX, isDarkColor, isHex, mix, nudgeForContrast, readableFill, readableOn, rgba } from "./portal-colors";
import { PORTAL_FONTS, type PortalFont } from "./portal-look";
import { menuCssVars, mergeMenus, resolveMenus, type ThemeMenus } from "./portal-menus";

export { contrastRatio, isDarkColor, isHex, luminance, mix, nudgeForContrast, readableFill, readableOn } from "./portal-colors";
export * from "./portal-menus";

export const PORTAL_THEME_PRESETS = ["warm-beige", "soft-blush", "crisp-white", "futuristic-dark"] as const;
export type PortalThemePreset = (typeof PORTAL_THEME_PRESETS)[number];
export const PATTERN_KINDS = ["dots", "polka", "grid", "diagonal", "dashes"] as const;
export type PatternKind = (typeof PATTERN_KINDS)[number];
export const BACKGROUND_TYPES = ["flat", "gradient", "pattern", "image"] as const;

const COLOR_KEYS = ["bg", "surface", "surfaceAlt", "text", "muted", "primary", "primaryFg", "primarySoft", "secondary", "secondaryFg", "link", "border", "success", "warning", "danger"] as const;
export type ThemeColorKey = (typeof COLOR_KEYS)[number];
export const THEME_COLOR_KEYS: readonly ThemeColorKey[] = COLOR_KEYS;

export type PortalThemeColors = Record<ThemeColorKey, string> & {
  /** Tier badge colours by key (a tier's id or a short name), drawn as --tier-<key>. */
  tier: Record<string, string>;
  medal: { gold: string; silver: string; bronze: string };
};
export type PortalThemeBackground = {
  type: (typeof BACKGROUND_TYPES)[number];
  gradient?: { from: string; to: string; angle: number };
  /** opacity is capped at 0.2 so a pattern never fights the text. */
  pattern?: { kind: PatternKind; color: string; size: number; opacity: number };
  imageUrl?: string;
  tile?: boolean;
};
export type PortalThemeSpec = {
  preset: PortalThemePreset | "custom";
  colors: PortalThemeColors;
  background: PortalThemeBackground;
  radius: { card: number; control: number };
  font: PortalFont;
  /** The left and top menus' own look: only what the team changed, the rest follows the theme (portal-menus.ts). */
  menus?: ThemeMenus;
};

const MEDALS = { gold: "#d4a017", silver: "#a3abb4", bronze: "#b86b3a" };

export const PRESET_LABELS: Record<PortalThemePreset, string> = {
  "warm-beige": "Warm Beige",
  "soft-blush": "Soft Blush",
  "crisp-white": "Crisp White",
  "futuristic-dark": "Futuristic Dark",
};

/** The four presets (Warm Beige and Futuristic Dark as specified; Soft Blush and Crisp White derived and contrast-checked). */
export const PORTAL_PRESETS: Record<PortalThemePreset, PortalThemeSpec> = {
  "warm-beige": {
    preset: "warm-beige",
    colors: {
      bg: "#f5efe6", surface: "#fffcf7", surfaceAlt: "#f3eadd", text: "#2a2017", muted: "#6f6152", primary: "#a85a24", primaryFg: "#ffffff",
      primarySoft: "#f3e1d0", secondary: "#e9decd", secondaryFg: "#2a2017", link: "#8e4818", border: "#e4d8c7",
      success: "#2e7d4f", warning: "#a86a0c", danger: "#b83a1e", tier: {}, medal: { ...MEDALS },
    },
    background: { type: "pattern", pattern: { kind: "dots", color: "#785a3c", size: 18, opacity: 0.1 } },
    radius: { card: 14, control: 10 },
    font: "Inter",
  },
  "soft-blush": {
    preset: "soft-blush",
    colors: {
      bg: "#fbeff1", surface: "#fffafb", surfaceAlt: "#f7e4e8", text: "#2b1a20", muted: "#6e5560", primary: "#c2416b", primaryFg: "#ffffff",
      primarySoft: "#f8dce4", secondary: "#f3e3e7", secondaryFg: "#2b1a20", link: "#a3305a", border: "#eed5dc",
      success: "#2e7d4f", warning: "#a86a0c", danger: "#b83a1e", tier: {}, medal: { ...MEDALS },
    },
    background: { type: "pattern", pattern: { kind: "polka", color: "#c2416b", size: 22, opacity: 0.07 } },
    radius: { card: 16, control: 12 },
    font: "Nunito",
  },
  "crisp-white": {
    preset: "crisp-white",
    colors: {
      bg: "#ffffff", surface: "#f8fafc", surfaceAlt: "#f1f5f9", text: "#0f172a", muted: "#475569", primary: "#2563eb", primaryFg: "#ffffff",
      primarySoft: "#dbeafe", secondary: "#eef2f7", secondaryFg: "#0f172a", link: "#1d4ed8", border: "#e2e8f0",
      success: "#15803d", warning: "#b45309", danger: "#b91c1c", tier: {}, medal: { ...MEDALS },
    },
    background: { type: "flat" },
    radius: { card: 12, control: 8 },
    font: "Inter",
  },
  "futuristic-dark": {
    preset: "futuristic-dark",
    colors: {
      bg: "#08090d", surface: "#111319", surfaceAlt: "#171a22", text: "#f1f3f8", muted: "#9ba3b4", primary: "#7c5cff", primaryFg: "#ffffff",
      primarySoft: "#221c45", secondary: "#20242f", secondaryFg: "#e6e9f0", link: "#a897ff", border: "#242835",
      success: "#3dd68c", warning: "#f5b840", danger: "#ff6b6b", tier: {}, medal: { gold: "#f2c14e", silver: "#c9d0da", bronze: "#e08b50" },
    },
    background: { type: "pattern", pattern: { kind: "grid", color: "#7c5cff", size: 32, opacity: 0.06 } },
    radius: { card: 14, control: 10 },
    font: "Inter",
  },
};

/** The pairs the contrast check looks at (WCAG: body text 4.5, large text and controls 3). */
export const CONTRAST_PAIRS: { fg: ThemeColorKey; bg: ThemeColorKey; min: number; what: string }[] = [
  { fg: "text", bg: "bg", min: 4.5, what: "Text on the page background" },
  { fg: "text", bg: "surface", min: 4.5, what: "Text on cards" },
  { fg: "muted", bg: "surface", min: 4.5, what: "Secondary text on cards" },
  // Buttons are controls with bold labels: 3:1 (WCAG large text and UI).
  { fg: "primaryFg", bg: "primary", min: 3, what: "Button text on the main colour" },
  { fg: "link", bg: "surface", min: 4.5, what: "Links on cards" },
];
export type ContrastResult = { fg: ThemeColorKey; bg: ThemeColorKey; what: string; ratio: number; min: number; ok: boolean; largeOk: boolean };

/** Every pair's ratio; `ok` meets body text (4.5:1), `largeOk` large text and controls (3:1). */
export function checkThemeContrast(colors: Pick<PortalThemeColors, ThemeColorKey>): ContrastResult[] {
  return CONTRAST_PAIRS.map((p) => {
    const ratio = contrastRatio(colors[p.fg], colors[p.bg]);
    return { ...p, ratio, ok: ratio >= p.min, largeOk: ratio >= 3 };
  });
}
/** Plain warnings for the pairs below their minimum (empty: all fine). */
export function contrastWarnings(colors: Pick<PortalThemeColors, ThemeColorKey>): string[] {
  return checkThemeContrast(colors)
    .filter((r) => !r.ok)
    .map((r) => `${r.what} is ${r.ratio}:1; it needs at least ${r.min}:1 to be easy to read.`);
}

/** A preset with the business's own main colour (and accent), its button text and soft tint worked out to stay readable. */
export function recolor(base: PortalThemeSpec, primary: string | null | undefined, accent?: string | null): PortalThemeSpec {
  if (!isHex(primary)) return structuredClone(base);
  const dark = isDarkColor(base.colors.surface);
  const colors = { ...base.colors, tier: { ...base.colors.tier }, medal: { ...base.colors.medal } };
  colors.primary = primary;
  colors.primaryFg = readableOn(primary);
  colors.primarySoft = mix(primary, dark ? base.colors.surface : "#ffffff", dark ? 0.78 : 0.86);
  colors.link = nudgeForContrast(isHex(accent) ? accent : primary, colors.surface);
  return { ...structuredClone(base), preset: "custom", colors };
}

/**
 * The theme a portal had before themes, from Branding's brand colour, accent and font: the portal's own light greys
 * with the business's colour, so nothing visibly changes when themes ship. The old light/dark default no longer
 * switches palettes (every portal used light when themes shipped); `dark: true` draws the old dark palette, for a team
 * that wants to start from it.
 */
export function legacyTheme(look: { brandColor?: string | null; accentColor?: string | null; defaultTheme?: string | null; font?: string | null }, opts: { dark?: boolean } = {}): PortalThemeSpec {
  const dark = !!opts.dark;
  const base = structuredClone(PORTAL_PRESETS[dark ? "futuristic-dark" : "crisp-white"]);
  if (dark) Object.assign(base.colors, { bg: "#0e0f13", surface: "#17181e", surfaceAlt: "#1d1e25", text: "#f2f3f5", muted: "#a1a3ad", border: "#2a2b33", secondary: "#24252d", secondaryFg: "#f2f3f5" });
  else Object.assign(base.colors, { bg: "#f6f6f8", surface: "#ffffff", surfaceAlt: "#f6f6f8", text: "#000000", muted: "#5d5d66", border: "#e7e7ec", secondary: "#efeff2", secondaryFg: "#000000" });
  base.background = { type: "flat" };
  base.radius = { card: 16, control: 12 };
  const themed = recolor(base, look.brandColor ?? "#4f46e5", look.accentColor);
  themed.font = (PORTAL_FONTS as readonly string[]).includes(look.font ?? "") ? (look.font as PortalFont) : "Inter";
  return themed;
}

// ── Checking a theme from the team or the AI ────────────────────────────────────────────────────────────────────
type Problem = string;
const clampInt = (v: unknown, lo: number, hi: number, what: string, problems: Problem[]) => {
  if (typeof v !== "number" || !Number.isFinite(v)) return problems.push(`${what} must be a number from ${lo} to ${hi}`), lo;
  if (v < lo || v > hi) problems.push(`${what} must be from ${lo} to ${hi}`);
  return Math.round(Math.min(hi, Math.max(lo, v)));
};
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const unknownKeys = (o: Record<string, unknown>, allowed: readonly string[], where: string, problems: Problem[]) => {
  for (const k of Object.keys(o)) if (!allowed.includes(k)) problems.push(`Unknown ${where} key "${k}"`);
};

/**
 * Checks a whole theme: colours #rrggbb (lowercased), no unknown keys, radius and pattern in range, a listed font.
 * `{ theme }` or `{ problems }`.
 */
export function parsePortalTheme(input: unknown): { theme: PortalThemeSpec; problems?: undefined } | { theme?: undefined; problems: string[] } {
  const problems: Problem[] = [];
  if (!isObj(input)) return { problems: ["The theme must be an object"] };
  unknownKeys(input, ["preset", "colors", "background", "radius", "font", "menus"], "theme", problems);
  const preset = input.preset ?? "custom";
  if (preset !== "custom" && !(PORTAL_THEME_PRESETS as readonly string[]).includes(preset as string)) problems.push(`preset must be one of ${[...PORTAL_THEME_PRESETS, "custom"].join(", ")}`);
  const base = PORTAL_PRESETS[(PORTAL_THEME_PRESETS as readonly string[]).includes(preset as string) ? (preset as PortalThemePreset) : "crisp-white"];
  const c = isObj(input.colors) ? input.colors : (problems.push("colors is required"), {});
  unknownKeys(c, [...COLOR_KEYS, "tier", "medal"], "colors", problems);
  const color = (v: unknown, what: string, fallback: string) => {
    if (v === undefined) return fallback;
    const s = typeof v === "string" ? v.trim().toLowerCase() : "";
    if (!HEX.test(s)) problems.push(`${what} must be a colour like #4f46e5`);
    return HEX.test(s) ? s : fallback;
  };
  const colors = {} as PortalThemeColors;
  for (const k of COLOR_KEYS) colors[k] = color(c[k], `colors.${k}`, base.colors[k]);
  colors.tier = {};
  if (c.tier !== undefined) {
    if (!isObj(c.tier)) problems.push("colors.tier must be an object of tier key → colour");
    else
      for (const [k, v] of Object.entries(c.tier).slice(0, 20)) {
        if (!/^[a-z0-9-]{1,40}$/i.test(k)) problems.push(`colors.tier key "${k}" must be letters, digits or hyphens`);
        else colors.tier[k.toLowerCase()] = color(v, `colors.tier.${k}`, "#888888");
      }
  }
  const m = c.medal === undefined ? {} : isObj(c.medal) ? c.medal : (problems.push("colors.medal must be an object"), {});
  unknownKeys(m, ["gold", "silver", "bronze"], "colors.medal", problems);
  colors.medal = { gold: color(m.gold, "colors.medal.gold", base.colors.medal.gold), silver: color(m.silver, "colors.medal.silver", base.colors.medal.silver), bronze: color(m.bronze, "colors.medal.bronze", base.colors.medal.bronze) };

  const b = input.background === undefined ? { type: "flat" } : isObj(input.background) ? input.background : (problems.push("background must be an object"), { type: "flat" });
  unknownKeys(b, ["type", "gradient", "pattern", "imageUrl", "tile"], "background", problems);
  const type = (BACKGROUND_TYPES as readonly string[]).includes(b.type as string) ? (b.type as PortalThemeBackground["type"]) : (problems.push(`background.type must be one of ${BACKGROUND_TYPES.join(", ")}`), "flat");
  const background: PortalThemeBackground = { type };
  if (type === "gradient") {
    const g = isObj(b.gradient) ? b.gradient : (problems.push("background.gradient is required for a gradient"), {});
    unknownKeys(g, ["from", "to", "angle"], "background.gradient", problems);
    background.gradient = { from: color(g.from ?? "", "background.gradient.from", colors.bg), to: color(g.to ?? "", "background.gradient.to", colors.bg), angle: g.angle === undefined ? 180 : clampInt(g.angle, 0, 360, "background.gradient.angle", problems) };
  } else if (type === "pattern") {
    const p = isObj(b.pattern) ? b.pattern : (problems.push("background.pattern is required for a pattern"), {});
    unknownKeys(p, ["kind", "color", "size", "opacity"], "background.pattern", problems);
    const kind = (PATTERN_KINDS as readonly string[]).includes(p.kind as string) ? (p.kind as PatternKind) : (problems.push(`background.pattern.kind must be one of ${PATTERN_KINDS.join(", ")}`), "dots");
    const opacity = typeof p.opacity === "number" && Number.isFinite(p.opacity) ? Math.min(0.2, Math.max(0.02, p.opacity)) : 0.08;
    background.pattern = { kind, color: color(p.color ?? colors.muted, "background.pattern.color", colors.muted), size: p.size === undefined ? 20 : clampInt(p.size, 8, 64, "background.pattern.size", problems), opacity: Math.round(opacity * 100) / 100 };
  } else if (type === "image") {
    if (typeof b.imageUrl !== "string" || !/^https:\/\/[^\s"<>()']+$/.test(b.imageUrl) || b.imageUrl.length > 1000) problems.push("background.imageUrl must be an https:// image address");
    else background.imageUrl = b.imageUrl;
    background.tile = b.tile === true;
  }
  const r = input.radius === undefined ? {} : isObj(input.radius) ? input.radius : (problems.push("radius must be an object"), {});
  unknownKeys(r, ["card", "control"], "radius", problems);
  const radius = { card: r.card === undefined ? base.radius.card : clampInt(r.card, 12, 16, "radius.card", problems), control: r.control === undefined ? base.radius.control : clampInt(r.control, 8, 12, "radius.control", problems) };
  const font = input.font === undefined ? base.font : (PORTAL_FONTS as readonly string[]).includes(input.font as string) ? (input.font as PortalFont) : (problems.push(`font must be one of ${PORTAL_FONTS.join(", ")}`), base.font);
  const menus = input.menus === undefined ? undefined : mergeMenus(undefined, input.menus);
  if (menus?.problems) problems.push(...menus.problems);
  if (problems.length) return { problems };
  return { theme: { preset: preset as PortalThemeSpec["preset"], colors, background, radius, font, ...(menus?.menus ? { menus: menus.menus } : {}) } };
}

/**
 * Whether a stored theme has only menu styling (`{ menus }`): the portal's colours still come from Branding and the
 * brand kit, so changing a menu never fixes the rest of the look in place.
 */
export const isMenusOnly = (stored: unknown): stored is { menus?: ThemeMenus } => isObj(stored) && !("colors" in stored) && Object.keys(stored).every((k) => k === "menus");

/** The stored theme if it's sound, else the one from the older Branding fields; with the stored menu styling, if any. */
export function effectiveTheme(stored: unknown, look: Parameters<typeof legacyTheme>[0]): PortalThemeSpec {
  if (!isObj(stored)) return legacyTheme(look);
  // Checked apart, so menu styling that can't be read never costs the portal its colours.
  const { menus: rawMenus, ...rest } = stored;
  const menus = rawMenus === undefined ? undefined : mergeMenus(undefined, rawMenus).menus;
  const theme = (isMenusOnly(stored) ? undefined : parsePortalTheme(rest).theme) ?? legacyTheme(look);
  return menus ? { ...theme, menus } : theme;
}

// ── Drawing it ──────────────────────────────────────────────────────────────────────────────────────────────────
/** The pattern as CSS background-image layers (no images fetched). */
export function patternCss(p: NonNullable<PortalThemeBackground["pattern"]>): { image: string; size: string } {
  const c = rgba(p.color, p.opacity);
  const s = `${p.size}px ${p.size}px`;
  switch (p.kind) {
    case "dots":
      return { image: `radial-gradient(${c} 1.2px, transparent 1.4px)`, size: s };
    case "polka":
      return { image: `radial-gradient(${c} 22%, transparent 24%)`, size: s };
    case "grid":
      return { image: `linear-gradient(${c} 1px, transparent 1px), linear-gradient(90deg, ${c} 1px, transparent 1px)`, size: s };
    case "diagonal":
      return { image: `repeating-linear-gradient(45deg, ${c} 0 1px, transparent 1px ${p.size / 2}px)`, size: "auto" };
    case "dashes":
      return { image: `linear-gradient(90deg, ${c} 50%, transparent 50%)`, size: `${p.size}px 2px` };
  }
}

const kebab = (k: string) => k.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
/** Devanagari (and other Indian scripts' common fallback) after the chosen font, so Hindi and Marathi never fall to a system font that clips. */
export const INDIC_FALLBACK = `"Noto Sans Devanagari"`;
export const portalFontStack = (font: PortalFont) => `${fontStack(font).replace(/, (sans-serif|serif)$/, "")}, ${INDIC_FALLBACK}, ${/Playfair|Merriweather/.test(font) ? "serif" : "sans-serif"}`;
/** The Google Fonts stylesheets: the theme's font and Noto Sans Devanagari (its files load only for Devanagari text). */
export const portalFontHrefs = (font: PortalFont) => [googleFontHref(font), "https://fonts.googleapis.com/css2?family=Noto+Sans+Devanagari:wght@400;500;600;700&display=swap"];

/** Every stylesheet the theme needs: its own font's and the menus' own fonts'. */
export function themeFontHrefs(theme: PortalThemeSpec): string[] {
  const m = resolveMenus(theme);
  return [...new Set([theme.font, m.left.font, m.top.font].flatMap(portalFontHrefs))];
}

/** How much of the frosted content canvas is its own colour; the rest is the page's background showing through. */
const SHEET_ALPHA = { light: 0.88, dark: 0.92 };

/**
 * The frosted canvas every portal page's content sits on (docs/PORTAL-THEME.md "The content canvas"): white on a theme
 * with light cards, a dark one from the theme's own page and card colours on a dark theme.
 */
export function portalSheet({ colors: c }: Pick<PortalThemeSpec, "colors">): { color: string; alpha: number } {
  if (!isDarkColor(c.surface)) return { color: "#ffffff", alpha: SHEET_ALPHA.light };
  return { color: isDarkColor(c.bg) ? mix(c.bg, c.surface, 0.5) : c.surface, alpha: SHEET_ALPHA.dark };
}

/**
 * What portal text can end up on, as solid colours: cards, their tints, and the canvas over whatever the background may
 * be (its colour, a gradient's ends, a pattern; black and white under a picture, whose colours we don't know).
 */
function textGrounds(theme: PortalThemeSpec): string[] {
  const { colors: c, background: b } = theme;
  const behind =
    b.type === "image" ? ["#000000", "#ffffff"]
    : b.type === "gradient" && b.gradient ? [b.gradient.from, b.gradient.to]
    : b.type === "pattern" && b.pattern ? [c.bg, mix(c.bg, b.pattern.color, b.pattern.opacity)]
    : [c.bg];
  const sheet = portalSheet(theme);
  const dark = isDarkColor(c.surface);
  // A tint on the other side of light and dark (a pale tint on a dark card) can't share one text colour with the rest.
  return [c.surface, ...[c.surfaceAlt, c.primarySoft, mix(c.surface, c.text, 0.07), ...behind.map((x) => mix(x, sheet.color, sheet.alpha))].filter((x) => isDarkColor(x) === dark)];
}

/**
 * The theme's text colours, moved darker (lighter on a dark theme) only as far as they need to be read everywhere portal
 * text sits: 7:1 for headings and body, 6:1 for descriptions, 4.5:1 for notes, links and coloured text (also on a soft
 * tint of itself). Colours that already pass stay exactly as the team picked them.
 */
export function portalInks(theme: PortalThemeSpec) {
  const c = theme.colors;
  const grounds = textGrounds(theme);
  const toward = isDarkColor(c.surface) ? "#ffffff" : "#000000";
  const ink = (hex: string, min: number, tint = 0) => {
    const reads = (x: string) => grounds.every((g) => contrastRatio(x, g) >= min) && (!tint || contrastRatio(x, mix(c.surface, x, tint)) >= min);
    let x = hex;
    for (let i = 1; i <= 25 && !reads(x); i++) x = mix(hex, toward, i * 0.04);
    return x;
  };
  const text = ink(c.text, 7);
  return {
    text,
    textSoft: ink(mix(text, c.surface, 0.22), 6),
    muted: ink(c.muted, 4.5),
    link: ink(c.link, 4.5, 0.16),
    primaryInk: ink(c.primary, 4.5, 0.16),
    success: ink(c.success, 4.5, 0.16),
    warning: ink(c.warning, 4.5, 0.16),
    danger: ink(c.danger, 4.5, 0.16),
  };
}

/**
 * The CSS variables the portal is drawn with (the wrapper's style): the theme's own (--bg, --surface, … --pattern), the
 * names older portal code reads (--portal-canvas, --portal-ink, --brand), and Tailwind's white and black, which every
 * portal page is drawn in (bg-white, text-black/60), mapped to the surface and the text colour.
 */
export function themeCssVars(theme: PortalThemeSpec): Record<string, string> {
  const c = theme.colors;
  const vars: Record<string, string> = {};
  for (const k of COLOR_KEYS) vars[`--${kebab(k)}`] = c[k];
  for (const [k, v] of Object.entries(c.tier)) vars[`--tier-${k}`] = v;
  vars["--medal-gold"] = c.medal.gold;
  vars["--medal-silver"] = c.medal.silver;
  vars["--medal-bronze"] = c.medal.bronze;
  vars["--radius-card"] = `${theme.radius.card}px`;
  vars["--radius-control"] = `${theme.radius.control}px`;
  vars["--font-portal"] = portalFontStack(theme.font);
  const bg = theme.background;
  vars["--pattern"] =
    bg.type === "pattern" && bg.pattern
      ? patternCss(bg.pattern).image
      : bg.type === "gradient" && bg.gradient
        ? `linear-gradient(${bg.gradient.angle}deg, ${bg.gradient.from}, ${bg.gradient.to})`
        : bg.type === "image" && bg.imageUrl
          ? `url("${bg.imageUrl}")`
          : "none";
  vars["--pattern-size"] = bg.type === "pattern" && bg.pattern ? patternCss(bg.pattern).size : bg.type === "image" && bg.tile ? "auto" : "cover";
  vars["--pattern-repeat"] = bg.type === "image" && !bg.tile ? "no-repeat" : "repeat";
  const inks = portalInks(theme);
  for (const [k, v] of Object.entries(inks)) vars[`--${kebab(k)}`] = v;
  const sheet = portalSheet(theme);
  vars["--sheet"] = rgba(sheet.color, sheet.alpha);
  // Colours the team picks for tiers, tags and teams are drawn as text within this lightness range (_ui/ink.ts).
  const dark = isDarkColor(c.surface);
  vars["--ink-l-min"] = dark ? "0.78" : "0";
  vars["--ink-l-max"] = dark ? "1" : "0.46";
  vars["--portal-canvas"] = c.bg;
  vars["--portal-ink"] = inks.text;
  vars["--primary"] = vars["--brand"] = readableFill(c.primary, c.primaryFg);
  vars["--on-brand"] = c.primaryFg;
  vars["--color-white"] = c.surface;
  vars["--color-black"] = inks.text;
  Object.assign(vars, portalScrollbarVars(theme));
  Object.assign(vars, menuCssVars(theme, portalFontStack));
  return vars;
}

/**
 * The portal's scrollbars (docs/UI.md "Scrollbars"): the theme's main colour, see-through, stronger under the mouse;
 * globals.css makes the bar from these. A main colour that would be lost on the page's background (black on a dark theme,
 * pale yellow on white) is lightened or darkened just enough to show.
 */
export const portalScrollbarVars = ({ colors: c }: PortalThemeSpec): Record<string, string> => ({
  "--scrollbar-ink": nudgeForContrast(c.primary, c.bg, 2),
  "--scrollbar-rest": "32%",
  "--scrollbar-hover": "60%",
});

/**
 * The page around the portal's wrapper: the page's own scrollbar is drawn on <html>, outside the wrapper, so it gets the
 * theme's scrollbar colour here, on the theme's background instead of the app's. ":root:root" wins over globals.css.
 */
export const portalPageCss = (theme: PortalThemeSpec) =>
  `:root:root{${Object.entries(portalScrollbarVars(theme)).map(([k, v]) => `${k}:${v}`).join(";")}}html body{background:${theme.colors.bg}}`;

/** Whether the theme reads as dark (its surface): the dark logo is used, and the browser's own controls go dark. */
export const isDarkTheme = (theme: PortalThemeSpec) => isDarkColor(theme.colors.surface);
