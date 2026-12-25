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
  portalInks,
  portalPageCss,
  portalSheet,
  type PortalThemeSpec,
  mix,
  portalScrollbarVars,
  themeCssVars,
} from "../src/portal-theme";

/** A cream wallpaper portal, dark ones, and brands whose own colours are too pale (or too dark) to be read as text. */
const THEMES: Record<string, PortalThemeSpec> = {
  ...PORTAL_PRESETS,
  "cream wallpaper": { ...PORTAL_PRESETS["warm-beige"], preset: "custom", colors: { ...PORTAL_PRESETS["warm-beige"].colors, bg: "#f5ecdc" }, background: { type: "image", imageUrl: "https://example.com/floral.webp", tile: true } },
  "pale yellow brand": { ...PORTAL_PRESETS["crisp-white"], preset: "custom", colors: { ...PORTAL_PRESETS["crisp-white"].colors, primary: "#facc15", primaryFg: "#1c1917", muted: "#a3a3a3", link: "#fde047", text: "#737373" } },
  "gradient": { ...PORTAL_PRESETS["soft-blush"], preset: "custom", background: { type: "gradient", gradient: { from: "#4c1d95", to: "#fbcfe8", angle: 160 } } },
  "dark, navy brand": { ...PORTAL_PRESETS["futuristic-dark"], preset: "custom", colors: { ...PORTAL_PRESETS["futuristic-dark"].colors, primary: "#1e3a8a", muted: "#475569" }, background: { type: "image", imageUrl: "https://example.com/night.webp" } },
};

describe("readable text on every portal theme", () => {
  for (const [name, theme] of Object.entries(THEMES)) {
    it(name, () => {
      const { surface } = theme.colors;
      const sheet = portalSheet(theme);
      const behind = theme.background.type === "image" ? ["#000000", "#ffffff"] : theme.background.gradient && theme.background.type === "gradient" ? [theme.background.gradient.from, theme.background.gradient.to] : [theme.colors.bg];
      const inks = portalInks(theme);
      for (const ground of [surface, ...behind.map((b) => mix(b, sheet.color, sheet.alpha))]) {
        expect(contrastRatio(inks.text, ground), `text on ${ground}`).toBeGreaterThanOrEqual(7);
        expect(contrastRatio(inks.textSoft, ground), `textSoft on ${ground}`).toBeGreaterThanOrEqual(6);
        for (const k of ["muted", "link", "primaryInk", "success", "warning", "danger"] as const) expect(contrastRatio(inks[k], ground), `${k} on ${ground}`).toBeGreaterThanOrEqual(4.5);
      }
      // The variables the portal is drawn with are these.
      const vars = themeCssVars(theme);
      expect(vars).toMatchObject({ "--text": inks.text, "--text-soft": inks.textSoft, "--muted": inks.muted, "--primary-ink": inks.primaryInk, "--color-black": inks.text });
      expect(vars["--sheet"]).toMatch(/^rgba?\(/);
      expect(sheet.alpha).toBeGreaterThanOrEqual(0.88);
    });
  }

  it("leaves colours that already read alone", () => {
    const t = PORTAL_PRESETS["warm-beige"];
    expect(portalInks(t).text).toBe(t.colors.text);
  });
});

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
    expect(vars).toMatchObject({ "--bg": "#08090d", "--surface-alt": "#171a22", "--primary-fg": "#ffffff", "--color-white": "#111319", "--color-black": "#f1f3f8", "--radius-card": "14px" });
    // Its violet is a shade deeper as a button, so the white label reads at 4.5:1.
    expect(contrastRatio(vars["--brand"]!, "#ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(vars["--primary"]).toBe(vars["--brand"]);
    expect(contrastRatio(vars["--brand"]!, "#7c5cff")).toBeLessThan(1.1);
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
