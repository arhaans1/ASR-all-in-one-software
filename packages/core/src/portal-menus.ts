/**
 * The member portal's left menu and top menu (docs/PORTAL-THEME.md "Menu styling"): what the team can set for each,
 * the look worked out from the theme for everything they didn't, the contrast check and the CSS variables. Browser-safe.
 *
 * Only what was set is stored (`theme.menus`), so a community that never touched its menus gets the defaults, on any
 * theme, and one that changed only a size keeps following its theme's colours.
 */
import { contrastRatio, HEX, isDarkColor, mix, nudgeForContrast, rgba } from "./portal-colors";
import { PORTAL_FONTS, type PortalFont } from "./portal-look";
import type { PortalThemeSpec } from "./portal-theme";

export const MENU_KEYS = ["left", "top"] as const;
export type MenuKey = (typeof MENU_KEYS)[number];
export const MENU_LABELS: Record<MenuKey, string> = { left: "Left menu", top: "Top menu" };

/** A menu's whole look. `radius` is the background's corners in px, `size` the text size in px. */
export type MenuLook = {
  background: boolean;
  backgroundColor: string;
  radius: number;
  font: PortalFont;
  size: number;
  color: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  activeBackground: string;
  activeColor: string;
};
export type MenuField = keyof MenuLook;
/** What the team set for a menu; a field left out follows the theme. */
export type MenuStyle = Partial<MenuLook>;
export type ThemeMenus = Partial<Record<MenuKey, MenuStyle>>;
/** A change to the menus: fields left out keep their value, null puts a field (or a whole menu) back to its default. */
export type MenusPatch = Partial<Record<MenuKey, { [K in MenuField]?: MenuLook[K] | null } | null>>;

/** Text sizes and corners stay in these ranges, so a menu can't break the layout. */
export const MENU_LIMITS: Record<MenuKey, { size: { min: number; max: number }; radius: { min: number; max: number } }> = {
  left: { size: { min: 13, max: 18 }, radius: { min: 0, max: 24 } },
  top: { size: { min: 13, max: 17 }, radius: { min: 0, max: 24 } },
};
const DEFAULT_SIZE = 15;

const COLOR_FIELDS = ["backgroundColor", "color", "activeBackground", "activeColor"] as const;
const SWITCH_FIELDS = ["background", "bold", "italic", "underline"] as const;
const NUMBER_FIELDS = ["size", "radius"] as const;
export const MENU_FIELDS: readonly MenuField[] = ["background", "backgroundColor", "radius", "font", "size", "color", "bold", "italic", "underline", "activeBackground", "activeColor"];

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const has = (list: readonly string[], k: string) => list.includes(k);

export type MergedMenus = { menus?: ThemeMenus; /** Numbers moved into their range, in plain words. */ adjusted: string[]; problems?: undefined } | { menus?: undefined; adjusted?: undefined; problems: string[] };

/**
 * The menus with a change applied, checked: only the fields given change, null clears one (or a whole menu). Sizes and
 * corners outside their range are moved to its nearest end; anything else that's wrong is refused with the field named.
 */
export function mergeMenus(current: ThemeMenus | null | undefined, patch: unknown): MergedMenus {
  if (!isObj(patch)) return { problems: ["menus must be an object with left and / or top"] };
  const problems: string[] = [];
  const adjusted: string[] = [];
  const next: ThemeMenus = structuredClone(current ?? {});
  for (const [key, change] of Object.entries(patch)) {
    if (!has(MENU_KEYS, key)) {
      problems.push(`Unknown menu "${key}": use left or top`);
      continue;
    }
    const menu = key as MenuKey;
    if (change === undefined) continue;
    if (change === null) {
      delete next[menu];
      continue;
    }
    if (!isObj(change)) {
      problems.push(`${menu} must be an object`);
      continue;
    }
    const style: Record<string, unknown> = { ...next[menu] };
    for (const [field, value] of Object.entries(change)) {
      const at = `${menu}.${field}`;
      if (!has(MENU_FIELDS, field)) problems.push(`Unknown ${menu} menu key "${field}"`);
      else if (value === undefined) continue;
      else if (value === null) delete style[field];
      else if (has(COLOR_FIELDS, field)) {
        const hex = typeof value === "string" ? value.trim().toLowerCase() : "";
        if (HEX.test(hex)) style[field] = hex;
        else problems.push(`${at} must be a colour like #4f46e5`);
      } else if (has(SWITCH_FIELDS, field)) {
        if (typeof value === "boolean") style[field] = value;
        else problems.push(`${at} must be true or false`);
      } else if (has(NUMBER_FIELDS, field)) {
        const { min, max } = MENU_LIMITS[menu][field as (typeof NUMBER_FIELDS)[number]];
        if (typeof value !== "number" || !Number.isFinite(value)) problems.push(`${at} must be a number from ${min} to ${max}`);
        else {
          const fit = Math.round(Math.min(max, Math.max(min, value)));
          if (fit !== value) adjusted.push(`${at}: ${value} became ${fit} (allowed: ${min} to ${max}, whole numbers)`);
          style[field] = fit;
        }
      } else if (has(PORTAL_FONTS, value as string)) style[field] = value;
      else problems.push(`${at} must be one of ${PORTAL_FONTS.join(", ")}`);
    }
    if (Object.keys(style).length) next[menu] = style as MenuStyle;
    else delete next[menu];
  }
  if (problems.length) return { problems };
  return { menus: Object.keys(next).length ? next : undefined, adjusted };
}

// ── The look ────────────────────────────────────────────────────────────────────────────────────────────────────────

const worst = (fg: string, backs: string[]) => Math.min(...backs.map((b) => contrastRatio(fg, b)));
/** The colour wanted if it reads well on every one of these, else near-black or white, whichever reads better. */
function readable(wanted: string, backs: string[]): string {
  if (worst(wanted, backs) >= 4.5) return wanted;
  return worst("#ffffff", backs) >= worst("#0b0b10", backs) ? "#ffffff" : "#0b0b10";
}
/** The page's own colours, for a menu drawn straight on it (a pattern is too faint to count; an image can't be read). */
function pageColors(theme: PortalThemeSpec): string[] {
  const g = theme.background.type === "gradient" ? theme.background.gradient : undefined;
  return g ? [theme.colors.bg, g.from, g.to] : [theme.colors.bg];
}

/** The card behind the left menu: the theme's own card, or a soft dark one on a dark page whose cards are light. */
function leftCard(theme: PortalThemeSpec): string {
  const { surface, bg } = theme.colors;
  const g = theme.background.type === "gradient" ? theme.background.gradient : undefined;
  const page = g ? mix(g.from, g.to, 0.5) : bg;
  return isDarkColor(surface) || !isDarkColor(page) ? surface : mix(page, "#ffffff", 0.08);
}

/** What each menu's text sits on: its background, else the page (left) or the top bar (top). */
function behind(menu: MenuKey, look: Pick<MenuLook, "background" | "backgroundColor">, theme: PortalThemeSpec): string[] {
  if (look.background) return [look.backgroundColor];
  return menu === "left" ? pageColors(theme) : [theme.colors.surface];
}

function resolve(menu: MenuKey, set: MenuStyle, theme: PortalThemeSpec): MenuLook {
  const c = theme.colors;
  // Off for the top menu until it's turned on, or given a colour.
  const background = set.background ?? (menu === "left" || set.backgroundColor !== undefined);
  const backgroundColor = set.backgroundColor ?? (menu === "left" ? leftCard(theme) : c.surfaceAlt);
  const activeBackground = set.activeBackground ?? c.primarySoft;
  return {
    background,
    backgroundColor,
    radius: set.radius ?? (menu === "left" ? theme.radius.card : 24),
    font: set.font ?? theme.font,
    size: set.size ?? DEFAULT_SIZE,
    color: set.color ?? readable(c.text, behind(menu, { background, backgroundColor }, theme)),
    bold: set.bold ?? true,
    italic: set.italic ?? false,
    underline: set.underline ?? false,
    activeBackground,
    activeColor: set.activeColor ?? nudgeForContrast(c.primary, activeBackground),
  };
}

/** Both menus' whole look: what the team set, and the theme's defaults for the rest. */
export const resolveMenus = (theme: PortalThemeSpec): Record<MenuKey, MenuLook> => ({ left: resolve("left", theme.menus?.left ?? {}, theme), top: resolve("top", theme.menus?.top ?? {}, theme) });
/** What "Reset to defaults" gives on this theme. */
export const menuDefaults = (theme: PortalThemeSpec) => resolveMenus({ ...theme, menus: undefined });

export type MenuContrast = { menu: MenuKey; pair: "text" | "active"; what: string; fg: string; bg: string; ratio: number; min: number; ok: boolean };
/** The menus' readability (WCAG AA, 4.5:1): the text on what's behind it, and the highlighted item's text on its background. */
export function checkMenuContrast(theme: PortalThemeSpec): MenuContrast[] {
  const looks = resolveMenus(theme);
  return MENU_KEYS.flatMap((menu) => {
    const look = looks[menu];
    const backs = behind(menu, look, theme);
    const bg = backs.reduce((a, b) => (contrastRatio(look.color, b) < contrastRatio(look.color, a) ? b : a));
    const row = (pair: MenuContrast["pair"], what: string, fg: string, on: string): MenuContrast => {
      const ratio = contrastRatio(fg, on);
      return { menu, pair, what: `${MENU_LABELS[menu]}: ${what}`, fg, bg: on, ratio, min: 4.5, ok: ratio >= 4.5 };
    };
    return [row("text", look.background ? "text on its background" : menu === "left" ? "text on the page background" : "text on the top bar", look.color, bg), row("active", "highlighted item's text on its background", look.activeColor, look.activeBackground)];
  });
}
/** Plain warnings for the pairs below 4.5:1 (empty: all fine). */
export const menuContrastWarnings = (theme: PortalThemeSpec) =>
  checkMenuContrast(theme)
    .filter((r) => !r.ok)
    .map((r) => `${r.what} is ${r.ratio}:1; it needs at least ${r.min}:1 to be easy to read.`);

/** The menus as CSS variables (--menu-left-…, --menu-top-…), drawn by the .portal-menu-… rules in globals.css. */
export function menuCssVars(theme: PortalThemeSpec, fontStackOf: (font: PortalFont) => string): Record<string, string> {
  const looks = resolveMenus(theme);
  const vars: Record<string, string> = {};
  for (const menu of MENU_KEYS) {
    const m = looks[menu];
    const set = (k: string, v: string) => (vars[`--menu-${menu}-${k}`] = v);
    set("bg", m.background ? m.backgroundColor : "transparent");
    // The phone's drawer and bottom tabs always need something behind them.
    set("panel", m.background ? m.backgroundColor : menu === "left" ? theme.colors.bg : rgba(theme.colors.surface, 0.95));
    set("shadow", m.background && menu === "left" ? `0 1px 2px rgba(16,24,40,0.04), 0 0 0 1px ${rgba(m.color, 0.08)}` : "none");
    set("radius", `${m.radius}px`);
    set("font", fontStackOf(m.font));
    set("size", `${m.size}px`);
    set("color", m.color);
    set("weight", m.bold ? "600" : "400");
    set("weight-active", m.bold ? "700" : "600");
    set("style", m.italic ? "italic" : "normal");
    set("line", m.underline ? "underline" : "none");
    set("active-bg", m.activeBackground);
    set("active-color", m.activeColor);
  }
  // Five tabs share a phone's width: their labels stay between 10 and 12 px.
  vars["--menu-top-phone-size"] = `${Math.min(12, Math.max(10, looks.top.size - 4))}px`;
  return vars;
}
