import sanitizeHtml from "sanitize-html";
import { isHtmlDesign, MAX_EMAIL_HTML, renderEmailText, type EmailDesign } from "./email-design";

/**
 * Cleans "Custom HTML" emails (server only): what's left is markup email clients understand.
 * Kept: the document (html, head, meta, title, style), tables and layout tags, links, images,
 * inline styles and the usual presentational attributes. Removed: scripts, event handlers (on…),
 * forms, iframes, embeds, SVG, links that aren't http(s), mailto or tel, and CSS that can run code
 * or pull in other files (expression(), javascript: URLs, @import, behaviours and bindings).
 * Merge tags such as {{contact.first_name}} and {{trigger_link.x}} stay as they are, also in links.
 */

const TAGS = [
  "html", "head", "body", "meta", "title", "style",
  "table", "thead", "tbody", "tfoot", "tr", "td", "th", "caption", "colgroup", "col",
  "div", "span", "p", "br", "hr", "h1", "h2", "h3", "h4", "h5", "h6",
  "a", "img", "strong", "b", "em", "i", "u", "s", "strike", "del", "ins", "sub", "sup", "small", "big", "mark",
  "font", "center", "blockquote", "pre", "code", "ul", "ol", "li", "dl", "dt", "dd",
  "section", "header", "footer", "article", "main", "nav", "aside", "figure", "figcaption", "abbr", "address", "wbr",
];

const COMMON = ["style", "class", "id", "align", "valign", "width", "height", "bgcolor", "border", "dir", "lang", "title", "role", "aria-*", "data-*"];

const OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: TAGS,
  allowedAttributes: {
    "*": COMMON,
    html: ["lang", "dir", "xmlns", "xmlns:v", "xmlns:o"],
    meta: ["charset", "name", "content"],
    a: ["href", "target", "rel", "name"],
    img: ["src", "alt", "width", "height", "border"],
    table: ["cellpadding", "cellspacing", "summary", "frame", "rules"],
    td: ["colspan", "rowspan", "nowrap", "scope", "headers", "abbr"],
    th: ["colspan", "rowspan", "nowrap", "scope", "headers", "abbr"],
    col: ["span"],
    colgroup: ["span"],
    font: ["color", "face", "size"],
    ol: ["start", "type", "reversed"],
    ul: ["type"],
    li: ["value"],
  },
  allowedSchemes: ["http", "https", "mailto", "tel"],
  allowedSchemesByTag: { img: ["http", "https"] },
  allowProtocolRelative: false,
  // <style> is needed for real-world emails (media queries); its CSS is cleaned below.
  allowVulnerableTags: true,
  nonTextTags: ["script", "textarea", "option", "noscript", "iframe", "frame", "frameset", "object", "embed", "applet", "svg", "math", "template", "canvas", "audio", "video", "select", "button"],
  // An image whose address was removed is dropped altogether.
  exclusiveFilter: (frame) => frame.tag === "img" && !frame.attribs.src,
  transformTags: {
    "*": (tagName, attribs) => {
      if (attribs.style !== undefined) {
        const style = cleanCss(attribs.style);
        if (style.trim()) attribs.style = style;
        else delete attribs.style;
      }
      // Links that open in a new tab can't reach back to the page that opened them.
      if (tagName === "a" && attribs.target) attribs.rel = "noopener noreferrer";
      return { tagName, attribs };
    },
  },
};

/** CSS without the parts that can run code or load other files. */
export function cleanCss(css: string) {
  let out = css;
  // Decode CSS escapes (\6a avascript) so the checks see what the client would.
  out = out.replace(/\\([0-9a-f]{1,6})\s?/gi, (_m, hex: string) => String.fromCodePoint(parseInt(hex, 16) || 0x20));
  out = out.replace(/\/\*[\s\S]*?\*\//g, "");
  out = out.replace(/@import\b[^;]*;?/gi, "");
  out = out.replace(/expression\s*\(/gi, "(");
  out = out.replace(/url\s*\(\s*(['"]?)\s*(javascript|vbscript|data)\s*:[^)]*\)/gi, "none");
  out = out.replace(/(javascript|vbscript)\s*:/gi, "");
  out = out.replace(/(-moz-binding|behavior)\s*:[^;}]*;?/gi, "");
  return out;
}

/** Cleans custom HTML (see the top of this file). Full documents keep their doctype. */
export function sanitizeEmailHtml(html: string) {
  const input = html.slice(0, MAX_EMAIL_HTML * 2);
  // Style sheets are raw text to the parser (textFilter never sees them), so their CSS is cleaned here.
  const clean = sanitizeHtml(input, OPTIONS)
    .replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style\s*>)/gi, (_m, open: string, css: string, close: string) => open + cleanCss(css).replace(/<\/?[a-z]/gi, "") + close)
    .trim();
  return /^\s*<!doctype/i.test(input) || /<html[\s>]/i.test(clean) ? `<!doctype html>\n${clean.replace(/^<!doctype[^>]*>\s*/i, "")}` : clean;
}

/** A design ready to store or send: custom HTML cleaned, block designs unchanged. */
export function cleanDesign<T extends EmailDesign | null | undefined>(design: T): T {
  if (!design || !isHtmlDesign(design)) return design;
  return { ...design, html: sanitizeEmailHtml(design.html) };
}

/** The plain-text version stored next to a design (workflow steps keep it in `body`). */
export function designBody(design: EmailDesign) {
  return (renderEmailText(design) || "(designed email)").slice(0, 10_000);
}
