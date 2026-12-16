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

/** One part's own CSS (docs/FUNNELS.md "Element CSS"): at most this long. */
export const MAX_NODE_CSS = 5_000;

/** Whether every { has its } (outside quotes and comments), never closing more than it opened. */
function balanced(css: string): boolean {
  let depth = 0;
  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (ch === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      if (end < 0) return false;
      i = end + 1;
    } else if (ch === '"' || ch === "'") {
      const end = css.indexOf(ch, i + 1);
      if (end < 0) return false;
      i = end;
    } else if (ch === "{") depth++;
    else if (ch === "}" && --depth < 0) return false;
  }
  return depth === 0;
}

/**
 * Why a part's own CSS can't be used, or null when it can: the page CSS's rules (it loads nothing and can't leave its
 * <style>), at most 5,000 characters, and its braces must balance, because it's drawn inside the part's own rule
 * (`.n-<id>{…}`, CSS nesting), which it mustn't close.
 */
export function nodeCssProblem(css: string): string | null {
  if (css.length > MAX_NODE_CSS) return "Keep a part's CSS under 5,000 characters";
  const page = customCssProblem(css);
  if (page) return page;
  if (!balanced(css)) return "Every { needs its } (and quotes and comments must be closed)";
  return null;
}

/** A part's CSS to draw inside its own rule, or "" when there's none or it can't be used. */
export const safeNodeCss = (css: unknown): string => (typeof css === "string" && css.trim() && !nodeCssProblem(css) ? css.trim() : "");
