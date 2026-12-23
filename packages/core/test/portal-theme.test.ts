import { describe, expect, it } from "vitest";
import {
  checkThemeContrast,
  contrastRatio,
  contrastWarnings,
  effectiveTheme,
  legacyTheme,
  parsePortalTheme,
  PORTAL_PRESETS,
  PORTAL_THEME_PRESETS,
  recolor,
  portalPageCss,
  portalScrollbarVars,
  themeCssVars,
} from "../src/portal-theme";

describe("portal theme", () => {
  it("every preset passes the contrast check", () => {
    for (const key of PORTAL_THEME_PRESETS) {
      const bad = checkThemeContrast(PORTAL_PRESETS[key].colors).filter((r) => !r.ok);
      expect(bad, key).toEqual([]);
      expect(parsePortalTheme(PORTAL_PRESETS[key]).theme, key).toBeTruthy();
    }
  });

  it("contrast ratios follow WCAG", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBe(21);
    expect(contrastRatio("#ffffff", "#ffffff")).toBe(1);
    expect(contrastWarnings({ ...PORTAL_PRESETS["crisp-white"].colors, muted: "#cccccc" })[0]).toMatch(/Secondary text on cards/);
  });

  it("rejects unknown keys, bad colours and out-of-range values", () => {
    expect(parsePortalTheme({ colors: { bg: "red" } }).problems).toContain("colors.bg must be a colour like #4f46e5");
    expect(parsePortalTheme({ colors: {}, sparkle: true }).problems).toContain('Unknown theme key "sparkle"');
    expect(parsePortalTheme({ colors: { glow: "#ffffff" } }).problems).toContain('Unknown colors key "glow"');
    expect(parsePortalTheme({ colors: {}, radius: { card: 30 } }).problems).toContain("radius.card must be from 12 to 16");
    expect(parsePortalTheme({ colors: {}, font: "Comic Sans" }).problems?.[0]).toMatch(/font must be one of/);
    expect(parsePortalTheme({ colors: {}, background: { type: "image", imageUrl: "javascript:alert(1)" } }).problems).toContain("background.imageUrl must be an https:// image address");
    // Pattern opacity is capped.
    const p = parsePortalTheme({ colors: {}, background: { type: "pattern", pattern: { kind: "dots", color: "#000000", size: 20, opacity: 0.9 } } });
    expect(p.theme?.background.pattern?.opacity).toBe(0.2);
    // Colours are lowercased; left-out ones come from the preset.
    const t = parsePortalTheme({ preset: "warm-beige", colors: { primary: "#AA5500" } }).theme!;
    expect(t.colors.primary).toBe("#aa5500");
    expect(t.colors.bg).toBe("#f5efe6");
  });

  it("the theme from older Branding keeps the portal's look: its light greys with the brand colour", () => {
    const light = legacyTheme({ brandColor: "#e11d48", defaultTheme: "light", font: "Poppins" });
    // Pure black, as before: the portal draws faded text with Tailwind black at 40–60%, which must keep its contrast.
    expect(light.colors).toMatchObject({ bg: "#f6f6f8", surface: "#ffffff", text: "#000000", primary: "#e11d48" });
    expect(light.font).toBe("Poppins");
    // The old default theme no longer switches palettes.
    expect(legacyTheme({ brandColor: "#22c55e", defaultTheme: "dark" }).colors).toMatchObject({ bg: "#f6f6f8", surface: "#ffffff" });
    const dark = legacyTheme({ brandColor: "#22c55e" }, { dark: true });
    expect(dark.colors).toMatchObject({ bg: "#0e0f13", surface: "#17181e", primary: "#22c55e" });
    // A light brand colour gets dark button text.
    expect(recolor(PORTAL_PRESETS["crisp-white"], "#facc15").colors.primaryFg).toBe("#0b0b10");
    expect(effectiveTheme(null, { brandColor: null }).colors.primary).toBe("#4f46e5");
    expect(effectiveTheme({ broken: true }, { brandColor: "#123456" }).colors.primary).toBe("#123456");
  });

  it("draws CSS variables, including the older names and Tailwind's white and black", () => {
    const vars = themeCssVars(PORTAL_PRESETS["futuristic-dark"]);
    expect(vars).toMatchObject({ "--bg": "#08090d", "--surface-alt": "#171a22", "--primary-fg": "#ffffff", "--color-white": "#111319", "--color-black": "#f1f3f8", "--brand": "#7c5cff", "--radius-card": "14px" });
    expect(vars["--pattern"]).toMatch(/linear-gradient/);
    expect(vars["--font-portal"]).toMatch(/"Inter", "Noto Sans Devanagari", sans-serif/);
  });

  it("draws the scrollbars in the theme's main colour, on the page and inside the portal", () => {
    expect(portalPageCss(PORTAL_PRESETS["futuristic-dark"])).toBe(
      ":root:root{--scrollbar-ink:#7c5cff;--scrollbar-rest:32%;--scrollbar-hover:60%}html body{background:#08090d}",
    );
    for (const theme of Object.values(PORTAL_PRESETS)) {
      expect(themeCssVars(theme)).toMatchObject({ "--scrollbar-ink": theme.colors.primary, "--scrollbar-rest": "32%", "--scrollbar-hover": "60%" });
    }
  });

  it("keeps the scrollbar visible when the main colour is close to the background", () => {
    for (const [base, primary] of [["futuristic-dark", "#0b0b10"], ["crisp-white", "#fef9c3"]] as const) {
      const theme = recolor(PORTAL_PRESETS[base], primary);
      expect(contrastRatio(portalScrollbarVars(theme)["--scrollbar-ink"]!, theme.colors.bg)).toBeGreaterThanOrEqual(2);
    }
  });
});
