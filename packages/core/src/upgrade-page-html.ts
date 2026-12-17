/**
 * Cleans an upgrade page's own HTML and CSS (docs/COMMUNITY.md "Upgrade pages"), strictly: no scripts, no event
 * handlers, no forms, frames or embeds, links and images on https only (links may also be mailto:, tel: or a page of the
 * portal), and CSS without imports, expressions, script URLs or fixed positioning. The portal shows the result in a
 * shadow root, so its CSS can't reach the rest of the page. Server-side (sanitize-html).
 */
import sanitizeHtml from "sanitize-html";
import { cleanCss } from "./email-html";

export const MAX_UPGRADE_HTML = 100_000;
export const MAX_UPGRADE_CSS = 50_000;

const TAGS = [
  "section", "div", "span", "p", "br", "hr", "h1", "h2", "h3", "h4", "h5", "h6", "strong", "b", "em", "i", "u", "s", "small",
  "mark", "sub", "sup", "blockquote", "q", "cite", "code", "pre", "ul", "ol", "li", "dl", "dt", "dd", "a", "img", "figure",
  "figcaption", "picture", "table", "thead", "tbody", "tfoot", "tr", "th", "td", "caption", "header", "footer", "main",
  "article", "aside", "nav", "details", "summary",
];

/** One CSS value or block made safe; also drops fixed positioning and non-https url()s. */
export function cleanUpgradeCss(css: string): string {
  let out = cleanCss(css.slice(0, MAX_UPGRADE_CSS * 2));
  out = out.replace(/@(import|charset|namespace)\b[^;]*;?/gi, "");
  out = out.replace(/url\s*\(\s*(['"]?)(?!https:\/\/)[^)]*\)/gi, "none");
  out = out.replace(/position\s*:\s*(fixed|sticky)/gi, "position:relative");
  out = out.replace(/<\/?[a-z!]/gi, "");
  return out.slice(0, MAX_UPGRADE_CSS).trim();
}

const OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: TAGS,
  allowedAttributes: {
    "*": ["class", "id", "style", "title", "role", "aria-label", "aria-hidden", "dir", "lang"],
    a: ["href", "target", "rel"],
    img: ["src", "srcset", "alt", "width", "height", "loading"],
    td: ["colspan", "rowspan"],
    th: ["colspan", "rowspan", "scope"],
    ol: ["start", "type"],
    details: ["open"],
  },
  allowedSchemes: ["https", "mailto", "tel"],
  allowedSchemesByTag: { img: ["https"] },
  allowProtocolRelative: false,
  disallowedTagsMode: "discard",
  nonTextTags: ["script", "style", "textarea", "option", "noscript", "iframe", "frame", "frameset", "object", "embed", "applet", "svg", "math", "template", "canvas", "audio", "video", "select", "button", "form", "input", "link", "meta", "base"],
  exclusiveFilter: (frame) => frame.tag === "img" && !frame.attribs.src,
  transformTags: {
    "*": (tagName, attribs) => {
      if (attribs.style !== undefined) {
        const style = cleanUpgradeCss(attribs.style);
        if (style) attribs.style = style;
        else delete attribs.style;
      }
      if (tagName === "a") {
        const href = attribs.href?.trim() ?? "";
        // Relative links stay inside the portal; anything else must be https, mailto or tel (sanitize-html checks those).
        if (href && !/^(https:|mailto:|tel:|\/(?!\/)|#)/i.test(href)) delete attribs.href;
        if (attribs.target) {
          attribs.target = "_blank";
          attribs.rel = "noopener noreferrer";
        }
      }
      if (tagName === "img") attribs.loading = "lazy";
      return { tagName, attribs };
    },
  },
};

/** The page's own HTML, cleaned; empty comes back as null. */
export function sanitizeUpgradeHtml(html: string | null | undefined): string | null {
  if (!html?.trim()) return null;
  const out = sanitizeHtml(html.slice(0, MAX_UPGRADE_HTML * 2), OPTIONS).trim();
  return out ? out.slice(0, MAX_UPGRADE_HTML) : null;
}

export function sanitizeUpgradeCss(css: string | null | undefined): string | null {
  if (!css?.trim()) return null;
  return cleanUpgradeCss(css) || null;
}
