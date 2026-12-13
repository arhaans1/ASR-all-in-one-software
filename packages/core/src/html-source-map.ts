import { Parser } from "htmlparser2";

/**
 * Click-to-edit for website (HTML) pages (docs/CUSTOM-PAGES.md "Editing in the preview"). The editor's preview gets a
 * copy of the page where each element carries `data-asr-src="<n>"` (its place in the code) and, when its text can be
 * changed in place, `data-asr-text`. A click in the preview finds the element's code, and a text or image change made
 * there is written back into just that element's part of the code. Only the editor's preview is annotated; published
 * pages are never changed by this.
 */
export const HTML_SRC_ATTR = "data-asr-src";
export const HTML_TEXT_ATTR = "data-asr-text";

export type HtmlSourceSpan = {
  tag: string;
  /** Index of the element's `<`. */
  start: number;
  /** Index of the `>` that ends its opening tag. */
  openEnd: number;
  /** Where its content starts and ends (`innerEnd` is null when there's no closing tag in the code). */
  innerStart: number;
  innerEnd: number | null;
  /** Just past the element (its closing tag, or its opening tag when there's none). */
  end: number;
  /** Its content is text, maybe with inline formatting (bold, links…), so it can be typed over in the preview. */
  editable: boolean;
};

const INLINE = new Set(["a", "b", "strong", "i", "em", "u", "s", "span", "small", "sup", "sub", "mark", "code", "br", "abbr", "q", "del", "ins", "time", "wbr"]);
/** Never annotated, and nothing inside them is (their content isn't page text). */
const SKIP = new Set(["head", "script", "style", "noscript", "template", "textarea", "select", "svg", "math", "iframe", "object", "canvas", "video", "audio"]);
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);

type Frame = { id: number | null; name: string; text: boolean; blocky: boolean };

/** The page's elements and their places in the code, and the copy of the page the editor's preview shows. */
export function mapHtmlSource(html: string): { annotated: string; spans: HtmlSourceSpan[] } {
  const spans: HtmlSourceSpan[] = [];
  const stack: Frame[] = [];
  let skip = 0;
  const parser = new Parser(
    {
      onopentag(name) {
        const start = parser.startIndex;
        const openEnd = parser.endIndex;
        let id: number | null = null;
        const named = html[start] === "<" && html.slice(start + 1, start + 1 + name.length).toLowerCase() === name;
        if (!skip && named && name !== "html" && name !== "body" && !SKIP.has(name)) {
          id = spans.length;
          spans.push({ tag: name, start, openEnd, innerStart: openEnd + 1, innerEnd: null, end: openEnd + 1, editable: false });
        }
        if (SKIP.has(name)) skip++;
        stack.push({ id, name, text: false, blocky: SKIP.has(name) });
      },
      ontext(text) {
        const top = stack[stack.length - 1];
        if (top && text.trim()) top.text = true;
      },
      onclosetag(name, implicit) {
        const f = stack.pop();
        if (!f) return;
        if (SKIP.has(name)) skip = Math.max(0, skip - 1);
        if (f.id !== null) {
          const s = spans[f.id]!;
          if (!implicit && !VOID.has(name) && html.startsWith("</", parser.startIndex)) {
            s.innerEnd = parser.startIndex;
            s.end = parser.endIndex + 1;
          }
          s.editable = s.innerEnd !== null && f.text && !f.blocky;
        }
        const parent = stack[stack.length - 1];
        if (parent) {
          if (INLINE.has(name)) {
            parent.text ||= f.text;
            parent.blocky ||= f.blocky;
          } else parent.blocky = true;
        }
      },
    },
    { lowerCaseTags: true, recognizeSelfClosing: true },
  );
  parser.end(html);

  // Insert the attributes after each annotated tag name, front to back.
  let out = "";
  let at = 0;
  spans.forEach((s, i) => {
    const pos = s.start + 1 + s.tag.length;
    out += html.slice(at, pos) + ` ${HTML_SRC_ATTR}="${i}"` + (s.editable ? ` ${HTML_TEXT_ATTR}` : "");
    at = pos;
  });
  return { annotated: out + html.slice(at), spans };
}

/** Plain text written back as HTML. */
export function escapeHtmlText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/ /g, "&nbsp;");
}

/** HTML typed in the preview, without the preview's own attributes. */
export function cleanEditedHtml(inner: string): string {
  return inner.replace(/\s(?:data-asr-src|data-asr-text|contenteditable)(?:="[^"]*")?/g, "");
}

/** The code with one element's content replaced by what was typed in the preview, or null when it can't be placed. */
export function applyPreviewTextEdit(html: string, spans: HtmlSourceSpan[], id: number, edit: { text?: string | null; html?: string | null }): string | null {
  const s = spans[id];
  if (!s || !s.editable || s.innerEnd === null) return null;
  const inner = typeof edit.text === "string" ? escapeHtmlText(edit.text) : typeof edit.html === "string" ? cleanEditedHtml(edit.html) : null;
  if (inner === null) return null;
  return html.slice(0, s.innerStart) + inner + html.slice(s.innerEnd);
}

/** The code with an image's address changed (its srcset is removed so the new picture shows), or null. */
export function applyPreviewImageEdit(html: string, spans: HtmlSourceSpan[], id: number, url: string): string | null {
  const s = spans[id];
  const clean = url.trim();
  if (!s || s.tag !== "img" || !clean || !/^(https:\/\/|\/(?!\/))/i.test(clean)) return null;
  const tag = html.slice(s.start, s.openEnd + 1);
  const value = clean.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  const srcRe = /(\ssrc\s*=\s*)("[^"]*"|'[^']*'|[^\s>]+)/i;
  let next = srcRe.test(tag) ? tag.replace(srcRe, `$1"${value}"`) : tag.replace(/^<img/i, `<img src="${value}"`);
  next = next.replace(/\ssrcset\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/i, "");
  return html.slice(0, s.start) + next + html.slice(s.openEnd + 1);
}
