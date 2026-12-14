/**
 * A page's custom CSS (docs/FUNNELS.md "Custom CSS"), zod-free so the visitor's page can check it again before drawing
 * it. It can't load anything or leave its <style>: no "<", no backslash escapes (so none of the words below can be
 * spelt another way), no url(), image-set(), src(), @import or @font-face. Images go in the Background image settings,
 * fonts in the Theme panel.
 */
export const MAX_CUSTOM_CSS = 20_000;
const BLOCKED = /<|\\|url\s*\(|image-set\s*\(|src\s*\(|@import|@font-face|@namespace|@charset/i;

/** Why this CSS can't be used, or null when it can. */
export function customCssProblem(css: string): string | null {
  if (css.length > MAX_CUSTOM_CSS) return "Keep the CSS under 20,000 characters";
  if (BLOCKED.test(css)) return "Custom CSS can't load files: leave out url(), @import, @font-face, < and backslashes";
  return null;
}

/** The CSS to draw, or "" when there's none or it can't be used. */
export const safeCustomCss = (css: unknown): string => (typeof css === "string" && css.trim() && !customCssProblem(css) ? css : "");
