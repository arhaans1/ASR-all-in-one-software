import { describe, expect, it } from "vitest";
import {
  checkMenuContrast,
  contrastRatio,
  effectiveTheme,
  isDarkColor,
  isMenusOnly,
  legacyTheme,
  MENU_LIMITS,
  menuContrastWarnings,
  menuDefaults,
  mergeMenus,
  parsePortalTheme,
  PORTAL_PRESETS,
  PORTAL_THEME_PRESETS,
  resolveMenus,
  themeCssVars,
  themeFontHrefs,
  type PortalThemeSpec,
} from "../src/portal-theme";

// docs/PORTAL-THEME.md "Menu styling": the defaults on light and dark themes, merging, ranges and contrast.
const light = PORTAL_PRESETS["warm-beige"];
const dark = PORTAL_PRESETS["futuristic-dark"];
const withColors = (colors: Partial<PortalThemeSpec["colors"]>, extra: Partial<PortalThemeSpec> = {}): PortalThemeSpec => ({ ...light, background: { type: "flat" }, ...extra, colors: { ...light.colors, ...colors } });

describe("menu defaults", () => {
  it("a light theme: the left menu on the theme's own card, larger, bolder and in the theme's full text colour", () => {
    const { left, top } = menuDefaults(legacyTheme({ brandColor: "#e11d48", font: "Poppins" }));
    expect(left).toMatchObject({ background: true, backgroundColor: "#ffffff", radius: 16, font: "Poppins", size: 15, color: "#000000", bold: true, italic: false, underline: false });
    expect(top).toMatchObject({ background: false, font: "Poppins", size: 15, color: "#000000", bold: true });
    expect(menuDefaults(light).left).toMatchObject({ backgroundColor: light.colors.surface, color: light.colors.text, activeBackground: light.colors.primarySoft });
  });

  it("a dark theme keeps its dark card, and a dark page with light cards gets a soft dark one, never white", () => {
    expect(menuDefaults(dark).left).toMatchObject({ backgroundColor: dark.colors.surface, color: dark.colors.text });
    for (const theme of [withColors({ bg: "#10131a" }), withColors({}, { background: { type: "gradient", gradient: { from: "#0b1020", to: "#1a1033", angle: 180 } } })]) {
      const { left } = menuDefaults(theme);
      expect(isDarkColor(left.backgroundColor)).toBe(true);
      expect(left.color).toBe("#ffffff");
    }
  });

  it("are easy to read on every preset, and for any brand colour from Branding", () => {
    for (const p of PORTAL_THEME_PRESETS) expect(menuContrastWarnings(PORTAL_PRESETS[p]), p).toEqual([]);
    for (const brandColor of ["#facc15", "#22c55e", "#4f46e5", "#e11d48", "#ffffff", "#000000", "#7f7f7f"]) {
      for (const darkBase of [false, true]) expect(menuContrastWarnings(legacyTheme({ brandColor }, { dark: darkBase })), brandColor).toEqual([]);
    }
  });

  it("follow a background the team picked: text and highlighted text stay readable until they pick those too", () => {
    const theme = { ...light, menus: { left: { backgroundColor: "#1b2559", activeBackground: "#111111" } } };
    expect(resolveMenus(theme).left.color).toBe("#ffffff");
    expect(menuContrastWarnings(theme)).toEqual([]);
    // Giving the top menu a colour shows its box; turning it off again wins.
    expect(resolveMenus({ ...light, menus: { top: { backgroundColor: "#1b2559" } } }).top.background).toBe(true);
    expect(resolveMenus({ ...light, menus: { top: { backgroundColor: "#1b2559", background: false } } }).top.background).toBe(false);
  });
});

describe("changing menus", () => {
  it("changes only the fields given; null resets one field or a whole menu", () => {
    const start = mergeMenus(undefined, { left: { size: 16, color: "#112233", bold: false }, top: { font: "Lato" } }).menus;
    const one = mergeMenus(start, { left: { italic: true } }).menus;
    expect(one).toEqual({ left: { size: 16, color: "#112233", bold: false, italic: true }, top: { font: "Lato" } });
    expect(mergeMenus(one, { left: { color: null } }).menus).toEqual({ left: { size: 16, bold: false, italic: true }, top: { font: "Lato" } });
    expect(mergeMenus(one, { left: null }).menus).toEqual({ top: { font: "Lato" } });
    expect(mergeMenus(one, { left: null, top: null }).menus).toBeUndefined();
    // The menus given aren't changed in place.
    expect(start).toEqual({ left: { size: 16, color: "#112233", bold: false }, top: { font: "Lato" } });
  });

  it("moves sizes and corners into their range and says so", () => {
    const r = mergeMenus(undefined, { left: { size: 60, radius: -4 }, top: { size: 2, radius: 15.6 } });
    expect(r.menus).toEqual({ left: { size: MENU_LIMITS.left.size.max, radius: 0 }, top: { size: MENU_LIMITS.top.size.min, radius: 16 } });
    expect(r.adjusted).toHaveLength(4);
    expect(r.adjusted![0]).toBe("left.size: 60 became 18 (allowed: 13 to 18, whole numbers)");
  });

  it("refuses unknown menus and fields, bad colours, fonts and types", () => {
    const why = (patch: unknown) => mergeMenus(undefined, patch).problems?.join("; ");
    expect(why({ right: {} })).toMatch(/Unknown menu "right"/);
    expect(why({ left: { glow: true } })).toBe('Unknown left menu key "glow"');
    expect(why({ left: { color: "red;}" } })).toBe("left.color must be a colour like #4f46e5");
    expect(why({ top: { font: "Comic Sans" } })).toMatch(/top.font must be one of/);
    expect(why({ top: { bold: "yes" } })).toBe("top.bold must be true or false");
    expect(why({ left: { size: "16" } })).toMatch(/left.size must be a number/);
    expect(why([])).toMatch(/must be an object/);
  });
});

describe("menu contrast", () => {
  it("warns about text and highlighted text below 4.5:1, with the ratio", () => {
    const theme = { ...light, menus: { left: { backgroundColor: "#ffffff", color: "#bbbbbb" }, top: { activeBackground: "#ffff00", activeColor: "#ffffff" } } };
    const bad = checkMenuContrast(theme).filter((c) => !c.ok);
    expect(bad.map((c) => `${c.menu}-${c.pair}`)).toEqual(["left-text", "top-active"]);
    expect(bad[0]).toMatchObject({ fg: "#bbbbbb", bg: "#ffffff", min: 4.5, ratio: contrastRatio("#bbbbbb", "#ffffff") });
    expect(menuContrastWarnings(theme)[0]).toMatch(/^Left menu: text on its background is 1\.9\d*:1; it needs at least 4\.5:1/);
  });

  it("checks a menu without a background against what's behind it: the page (both ends of a gradient) or the top bar", () => {
    const page = withColors({ bg: "#ffffff" }, { background: { type: "gradient", gradient: { from: "#ffffff", to: "#333333", angle: 90 } } });
    expect(checkMenuContrast({ ...page, menus: { left: { background: false, color: "#222222" } } })[0]).toMatchObject({ bg: "#333333", ok: false });
    expect(checkMenuContrast({ ...light, menus: { top: { color: "#fffff0" } } })[2]).toMatchObject({ what: "Top menu: text on the top bar", bg: light.colors.surface, ok: false });
  });
});

describe("in the theme", () => {
  it("is part of a whole theme, or stored alone on a portal drawn from Branding, whose colours keep following it", () => {
    expect(parsePortalTheme({ ...light, menus: { left: { size: 99 } } }).theme?.menus).toEqual({ left: { size: 18 } });
    expect(parsePortalTheme({ ...light, menus: { left: { nope: 1 } } }).problems).toEqual(['Unknown left menu key "nope"']);
    expect(parsePortalTheme(light).theme).not.toHaveProperty("menus");

    const stored = { menus: { top: { size: 16 } } };
    expect(isMenusOnly(stored)).toBe(true);
    expect(isMenusOnly(light)).toBe(false);
    const theme = effectiveTheme(stored, { brandColor: "#0f766e", font: "Lato" });
    expect(theme).toMatchObject({ colors: { primary: "#0f766e" }, font: "Lato", menus: { top: { size: 16 } } });
    expect(effectiveTheme({ menus: { top: { size: 16 } } }, { brandColor: "#b91c1c" }).colors.primary).toBe("#b91c1c");
  });

  it("menu styling that can't be read never costs the portal its colours", () => {
    const theme = effectiveTheme({ ...dark, menus: { left: { fromTheFuture: 1 } } }, {});
    expect(theme.colors.bg).toBe(dark.colors.bg);
    expect(theme.menus).toBeUndefined();
  });

  it("draws CSS variables and loads each menu's font once", () => {
    const vars = themeCssVars({ ...light, menus: { left: { background: false, italic: true }, top: { size: 17, bold: false, underline: true, font: "Lato", backgroundColor: "#000000" } } });
    expect(vars).toMatchObject({ "--menu-left-bg": "transparent", "--menu-left-shadow": "none", "--menu-left-panel": light.colors.bg, "--menu-left-style": "italic", "--menu-left-weight": "600" });
    expect(vars).toMatchObject({ "--menu-top-bg": "#000000", "--menu-top-size": "17px", "--menu-top-phone-size": "12px", "--menu-top-weight": "400", "--menu-top-line": "underline" });
    expect(vars["--menu-top-font"]).toMatch(/"Lato"/);
    expect(themeFontHrefs(light)).toHaveLength(2);
    expect(themeFontHrefs({ ...light, menus: { top: { font: "Lato" } } }).filter((h) => h.includes("Lato"))).toHaveLength(1);
  });
});
