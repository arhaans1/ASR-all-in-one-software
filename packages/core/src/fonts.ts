// Font helpers the visitor's browser needs (page and form fonts). No zod here, so published pages don't download the
// schema library; form-theme.ts and page-schema.ts re-export them.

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
  const serif = /serif|playfair|merriweather|lora|baskerville|georgia|times|fraunces/i.test(families[0] ?? "") && !/sans/i.test(families[0] ?? "");
  const quoted = families.map((f) => (SYSTEM_FONTS.has(f.toLowerCase()) ? f : `"${f}"`));
  if (!families.some((f) => /^(sans-serif|serif|monospace|system-ui)$/i.test(f))) quoted.push(serif ? "serif" : "sans-serif");
  return quoted.join(", ");
}

/** The page's fonts as CSS stacks and the Google Fonts stylesheets to load (none for system fonts). */
export function pageFonts(theme: { headingFont?: string; bodyFont?: string }): { heading: string | null; body: string | null; hrefs: string[] } {
  const clean = (v: string | undefined) => (v && isFontName(v.trim()) ? v.trim() : null);
  const heading = clean(theme.headingFont);
  const body = clean(theme.bodyFont);
  const families = [...new Set([heading, body].map((f) => googleFontFamily(f)).filter((f): f is string => !!f))];
  return { heading: heading ? fontStack(heading) : null, body: body ? fontStack(body) : null, hrefs: families.map(googleFontHref) };
}
