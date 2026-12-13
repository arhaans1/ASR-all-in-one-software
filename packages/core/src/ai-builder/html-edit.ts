import { UserFacingError } from "../errors";

/**
 * Targeted edits to a custom HTML page (docs/AI-BUILDER.md "Edits"): replace exact snippets instead of rewriting the
 * whole page, so a headline change costs a few hundred tokens, not the page. Each `find` must appear exactly once
 * (or set `all`), and the edits apply in order, all or none.
 */
export type HtmlEdit = { find: string; replace: string; all?: boolean };

export function applyHtmlEdits(html: string, edits: HtmlEdit[]): { html: string; replaced: number } {
  if (!edits.length) throw new UserFacingError("Pass at least one edit.");
  let out = html;
  let replaced = 0;
  edits.forEach((e, i) => {
    if (!e.find) throw new UserFacingError(`Edit ${i + 1}: "find" is empty.`);
    const count = out.split(e.find).length - 1;
    if (count === 0) {
      throw new UserFacingError(`Edit ${i + 1}: the text to find isn't on the page (it must match exactly, spaces and line breaks included). Use get_page_html with search to copy the exact text.`);
    }
    if (count > 1 && !e.all) throw new UserFacingError(`Edit ${i + 1}: the text to find appears ${count} times. Include more of the surrounding HTML so it's unique, or set all: true.`);
    out = e.all ? out.split(e.find).join(e.replace) : out.replace(e.find, () => e.replace);
    replaced += e.all ? count : 1;
  });
  return { html: out, replaced };
}

/** Where `query` appears in the HTML, with some HTML around each match (for exact edits), at most `max` matches. */
export function searchHtml(html: string, query: string, opts: { around?: number; max?: number } = {}): { at: number; snippet: string }[] {
  const around = opts.around ?? 400;
  const max = opts.max ?? 8;
  const out: { at: number; snippet: string }[] = [];
  if (!query) return out;
  const hay = html.toLowerCase();
  const needle = query.toLowerCase();
  let from = 0;
  while (out.length < max) {
    const at = hay.indexOf(needle, from);
    if (at < 0) break;
    out.push({ at, snippet: html.slice(Math.max(0, at - around), Math.min(html.length, at + query.length + around)) });
    from = at + needle.length;
  }
  return out;
}

/** A short outline of a page (its title and headings) so the model can find its way without reading all of it. */
export function htmlOutline(html: string, max = 40): string[] {
  const out: string[] = [];
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1];
  if (title) out.push(`title: ${clean(title)}`);
  const re = /<(h[1-3]|button)\b([^>]*)>([\s\S]{0,300}?)<\/\1>|<(section|form)\b([^>]*)>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) && out.length < max) {
    const tag = (m[1] ?? m[4] ?? "").toLowerCase();
    const attrs = m[2] ?? m[5] ?? "";
    const id = /\bid="([^"]+)"/.exec(attrs)?.[1];
    const form = /data-asr-form="([^"]+)"/.exec(attrs)?.[1];
    const text = m[3] ? clean(m[3]).slice(0, 100) : "";
    out.push(`${tag}${id ? `#${id}` : ""}${form ? ` data-asr-form=${form}` : ""}${text ? `: ${text}` : ""}`);
  }
  return out;
}

const clean = (s: string) => s.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
