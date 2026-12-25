/** The portal theme's colour maths (docs/PORTAL-THEME.md), browser-safe: portal-theme.ts and portal-menus.ts use it. */

// ── Colour maths (WCAG 2.x) ─────────────────────────────────────────────────────────────────────────────────────
export const HEX = /^#[0-9a-f]{6}$/;
export const isHex = (v: unknown): v is string => typeof v === "string" && HEX.test(v);
export const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
const toHex = (c: number[]) => `#${c.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0")).join("")}`;
export function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrastRatio(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
  return Math.round(((x + 0.05) / (y + 0.05)) * 100) / 100;
}
/** a mixed toward b by t (0..1). */
export const mix = (a: string, b: string, t: number) => toHex(rgb(a).map((v, i) => v + (rgb(b)[i]! - v) * t));
export const isDarkColor = (hex: string) => luminance(hex) < 0.18;
/** Black or white, whichever reads better on this colour. */
export const readableOn = (hex: string) => (contrastRatio(hex, "#ffffff") >= contrastRatio(hex, "#0b0b10") ? "#ffffff" : "#0b0b10");
/** The colour darkened (or lightened, on a dark surface) until it reaches `min` against `on`. */
export function nudgeForContrast(hex: string, on: string, min = 4.5): string {
  const toward = isDarkColor(on) ? "#ffffff" : "#000000";
  let c = hex;
  for (let i = 1; i <= 20 && contrastRatio(c, on) < min; i++) c = mix(hex, toward, i * 0.05);
  return c;
}
/** The colour as rgba(…) at an opacity. */
export const rgba = (hex: string, a: number) => `rgba(${rgb(hex).join(",")},${a})`;

/**
 * A button colour whose label is just short of 4.5:1, moved the last bit (a barely visible change of shade). A colour
 * further off is the team's own choice, confirmed when they saved it, and stays.
 */
export function readableFill(fill: string, label = "#ffffff"): string {
  if (!isHex(fill) || !isHex(label) || contrastRatio(fill, label) < 4) return fill;
  const away = isDarkColor(label) ? "#ffffff" : "#000000";
  let x = fill;
  for (let i = 1; i <= 10 && contrastRatio(x, label) < 4.55; i++) x = mix(fill, away, i * 0.01);
  return x;
}
