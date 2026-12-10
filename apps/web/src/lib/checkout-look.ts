import { pageFonts } from "@asr/core/fonts";
import { buttonBackground, cleanPageTokens, isDarkHex, radiusCss } from "@asr/core/page-tokens";
import type { CSSProperties } from "react";

/**
 * The checkout's look when the product is sold in a funnel (docs/FUNNELS.md "Checkout on your domain"): the funnel
 * page's brand colour, light / dark style, fonts and theme tokens, as the `--ck-*` variables the checkout card and form
 * read. Without them the checkout keeps its plain look. Server-only; every value is a #rrggbb colour, a number or a
 * checked font name, so nothing else can reach the CSS.
 */
export type CheckoutLook = { style: CSSProperties; color: string; fontHrefs: string[] };

const HEX6 = /^#[0-9a-f]{6}$/i;

/** Readable text (near-black / white) on a colour. */
const onColor = (hex: string) => (isDarkHex(hex) ? "#ffffff" : "#0b0b0f");

export function checkoutLook(theme: Record<string, unknown> | null): CheckoutLook | null {
  if (!theme) return null;
  const primary = typeof theme.primaryColor === "string" && HEX6.test(theme.primaryColor) ? theme.primaryColor.toLowerCase() : "#4f46e5";
  const dark = theme.style === "dark";
  const t = cleanPageTokens(theme.tokens) ?? {};
  const fonts = pageFonts({
    headingFont: typeof theme.headingFont === "string" ? theme.headingFont : undefined,
    bodyFont: typeof theme.bodyFont === "string" ? theme.bodyFont : undefined,
  });
  const bg = t.background ?? (dark ? "#0b0b10" : "#f6f6f8");
  const surface = t.surface ?? (dark ? "#16161d" : "#ffffff");
  const onSurfaceDark = isDarkHex(surface);
  const text = t.text ?? (onSurfaceDark ? "#ffffff" : "#0b0b10");
  const style: Record<string, string> = {
    "--ck-bg": bg,
    "--ck-surface": surface,
    "--ck-text": text,
    "--ck-heading": t.heading ?? text,
    "--ck-muted": t.muted ?? `color-mix(in srgb, ${text} 62%, transparent)`,
    "--ck-border": t.border ?? `color-mix(in srgb, ${text} 18%, transparent)`,
    "--ck-soft": `color-mix(in srgb, ${text} 6%, transparent)`,
    "--ck-ring": `color-mix(in srgb, ${text} 8%, transparent)`,
    "--ck-input": onSurfaceDark ? `color-mix(in srgb, ${text} 6%, ${surface})` : "#ffffff",
    "--ck-back": `color-mix(in srgb, ${t.text ?? (isDarkHex(bg) ? "#ffffff" : "#0b0b10")} 65%, transparent)`,
    "--ck-btn-bg": t.accent2 ? buttonBackground(primary, t) : primary,
    "--ck-btn-text": t.buttonText ?? onColor(primary),
    ...(t.buttonRadius !== undefined ? { "--ck-btn-r": radiusCss(t.buttonRadius) } : {}),
    ...(t.radius !== undefined ? { "--ck-card-r": `${t.radius}px` } : {}),
    ...(fonts.heading ? { "--ck-heading-font": fonts.heading } : {}),
    ...(fonts.body ? { fontFamily: fonts.body } : {}),
    colorScheme: isDarkHex(bg) ? "dark" : "light",
  };
  return { style: style as CSSProperties, color: primary, fontHrefs: fonts.hrefs };
}
