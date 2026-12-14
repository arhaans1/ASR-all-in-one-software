// Rich text in Paragraph elements (docs/FUNNELS.md "Page builder"): a small allowlist of tags, cleaned when saved and
// again when drawn. No dependencies (published pages import it). The output only ever holds these tags, written by
// us: text outside them has < and > escaped, attributes are rebuilt from strict patterns, and every tag is closed.

const ALLOWED = new Set(["p", "br", "strong", "b", "em", "i", "u", "s", "ul", "ol", "li", "a", "span", "h2", "h3", "h4", "blockquote", "mark", "sub", "sup"]);
const VOID = new Set(["br"]);
/** Whose content is dropped with them. */
const DROP_CONTENT = new Set(["script", "style", "iframe", "object", "embed", "textarea", "noscript", "template", "title", "svg", "math", "select", "head"]);
/** Longest rich text (characters). */
export const RICH_TEXT_MAX = 50_000;

const HEX = /^#[0-9a-f]{6}([0-9a-f]{2})?$/i;
const SAFE_HREF = /^(?:https?:\/\/|mailto:|tel:|#|\/(?!\/))[^\s"'<>`\\]*$/i;

const RGB = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*(?:,\s*(1|0|0?\.\d+)\s*)?\)$/;
const hex2 = (n: number) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, "0");

/** A colour as #rrggbb(aa), from hex or from rgb() / rgba() (how editors read colours back from the page), else null. */
function cleanColor(value: string): string | null {
  if (HEX.test(value)) return value;
  const m = RGB.exec(value);
  if (!m) return null;
  const alpha = m[4] === undefined ? "" : hex2(Number(m[4]) * 255);
  return `#${hex2(+m[1]!)}${hex2(+m[2]!)}${hex2(+m[3]!)}${alpha === "ff" ? "" : alpha}`;
}

function cleanStyle(raw: string): string {
  const out: string[] = [];
  for (const decl of raw.split(";")) {
    const i = decl.indexOf(":");
    if (i < 0) continue;
    const prop = decl.slice(0, i).trim().toLowerCase();
    const value = decl.slice(i + 1).trim().toLowerCase();
    if (prop === "color" || prop === "background-color") {
      const c = cleanColor(value);
      if (c) out.push(`${prop}:${c}`);
    }
    else if (prop === "text-align" && /^(left|center|right|justify)$/.test(value)) out.push(`${prop}:${value}`);
    else if (prop === "font-weight" && /^[1-9]00$/.test(value)) out.push(`${prop}:${value}`);
    else if (prop === "font-size" && /^\d{1,3}px$/.test(value) && Number.parseInt(value) >= 8 && Number.parseInt(value) <= 120) out.push(`${prop}:${value}`);
  }
  return out.join(";");
}

function attrsOf(raw: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const m of raw.matchAll(/([a-zA-Z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) map.set(m[1]!.toLowerCase(), m[2] ?? m[3] ?? "");
  return map;
}

const escText = (s: string) => s.replace(/</g, "&lt;").replace(/>/g, "&gt;");
const escAttr = (s: string) => s.replace(/&(?!(?:[a-z]+|#\d+|#x[0-9a-f]+);)/gi, "&amp;").replace(/"/g, "&quot;");

/** Inline formatting only (headlines): no paragraphs, lists, headings, quotes or links. */
const INLINE = new Set(["br", "strong", "b", "em", "i", "u", "s", "span", "mark", "sub", "sup"]);
/** Longest headline rich text (characters). */
export const INLINE_RICH_TEXT_MAX = 5_000;

/** The rich text with only the allowed tags and attributes (links: http(s), mailto, tel, #anchors and paths). */
export function cleanRichText(html: unknown): string {
  return clean(typeof html === "string" ? html.slice(0, RICH_TEXT_MAX) : "", ALLOWED);
}

/**
 * A headline's rich text (docs/FUNNELS.md "Page builder"): inline formatting only (bold, italic, underline, strike,
 * word colours and highlights); separate paragraphs become line breaks, as a headline is one block.
 */
export function cleanInlineRichText(html: unknown): string {
  const input = typeof html === "string" ? html.slice(0, INLINE_RICH_TEXT_MAX) : "";
  return clean(input.replace(/<\/p>\s*<p\b[^>]*>/gi, "<br>"), INLINE)
    .replace(/^(?:<br>)+|(?:<br>)+$/g, "")
    .trim();
}

/** Whether inline rich text has any formatting (else the plain text says it all). */
export function hasInlineFormatting(html: string): boolean {
  return /<(?!br>)[a-z]/i.test(html);
}

function clean(input: string, allowed: ReadonlySet<string>): string {
  let out = "";
  const stack: string[] = [];
  let skip: string | null = null;
  let pos = 0;
  const re = /<!--[\s\S]*?(?:-->|$)|<(\/?)([a-zA-Z][a-zA-Z0-9]*)([^<>]*)>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(input))) {
    const text = input.slice(pos, m.index);
    pos = re.lastIndex;
    if (!skip) out += escText(text);
    if (m[0].startsWith("<!--")) continue;
    const closing = m[1] === "/";
    const name = m[2]!.toLowerCase();
    if (skip) {
      if (closing && name === skip) skip = null;
      continue;
    }
    if (DROP_CONTENT.has(name)) {
      if (!closing && !m[3]!.trim().endsWith("/")) skip = name;
      continue;
    }
    if (!allowed.has(name)) continue;
    if (closing) {
      const at = stack.lastIndexOf(name);
      if (at < 0) continue;
      while (stack.length > at) out += `</${stack.pop()}>`;
      continue;
    }
    if (VOID.has(name)) {
      out += `<${name}>`;
      continue;
    }
    const attrs = attrsOf(m[3]!);
    let extra = "";
    if (name === "a") {
      const href = (attrs.get("href") ?? "").trim();
      if (SAFE_HREF.test(href)) extra += ` href="${escAttr(href)}"`;
      if (attrs.get("target") === "_blank") extra += ' target="_blank" rel="noopener noreferrer"';
    }
    const style = attrs.has("style") ? cleanStyle(attrs.get("style")!) : "";
    if (style) extra += ` style="${escAttr(style)}"`;
    out += `<${name}${extra}>`;
    stack.push(name);
  }
  if (!skip) out += escText(input.slice(pos));
  while (stack.length) out += `</${stack.pop()}>`;
  return out;
}

/** Plain text to rich text: paragraphs from blank lines, line breaks kept. */
export function textToRichText(text: string): string {
  return text
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${escText(p.replace(/&/g, "&amp;")).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

/** The words of rich text (search, AI context, layers). */
export function richTextToPlain(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|li|h[1-6]|blockquote)>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
