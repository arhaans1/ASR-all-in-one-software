import { Marked, type Tokens } from "marked";
import sanitizeHtml from "sanitize-html";
import TurndownService from "turndown";

/**
 * The one format every doc is stored in (docs/DOCS.md): HTML in a fixed set of tags, the ones the editor (TipTap)
 * writes. Everything that comes in (the editor's saves, Markdown and HTML from AI apps, Word and Google Docs imports)
 * goes through sanitizeDocHtml, so the print view, the Markdown reader and the Word export only ever meet these tags.
 */

export const DOC_MAX_HTML_BYTES = 2_000_000;
export const DOC_TITLE_MAX = 200;

const ALIGN = [/^(left|right|center|justify)$/];

const SANITIZE: sanitizeHtml.IOptions = {
  allowedTags: [
    "p", "h1", "h2", "h3", "h4", "strong", "em", "u", "s", "code", "pre", "blockquote", "ul", "ol", "li", "a", "img", "hr", "br",
    "table", "colgroup", "col", "thead", "tbody", "tr", "th", "td", "mark", "sub", "sup",
  ],
  allowedAttributes: {
    a: ["href", "target", "rel"],
    img: ["src", "alt", "title", "width", "height"],
    ol: ["start"],
    ul: ["data-type"],
    li: ["data-type", "data-checked"],
    th: ["colspan", "rowspan", "colwidth"],
    td: ["colspan", "rowspan", "colwidth"],
    p: ["style"],
    h1: ["style"], h2: ["style"], h3: ["style"], h4: ["style"],
    code: ["class"],
  },
  allowedStyles: { p: { "text-align": ALIGN }, h1: { "text-align": ALIGN }, h2: { "text-align": ALIGN }, h3: { "text-align": ALIGN }, h4: { "text-align": ALIGN } },
  allowedClasses: { code: ["language-*"] },
  allowedSchemes: ["http", "https", "mailto", "tel"],
  allowedSchemesByTag: { img: ["http", "https", "data"] },
  allowProtocolRelative: false,
  // The editor's checkbox markup (<label><input><span>) and wrappers are dropped; their text stays.
  nonTextTags: ["style", "script", "textarea", "option", "noscript", "title", "head", "label", "button", "select"],
  transformTags: {
    b: "strong",
    i: "em",
    strike: "s",
    del: "s",
    ins: "u",
    h5: "h4",
    h6: "h4",
    a: (tagName, attribs) => ({
      tagName,
      attribs: { ...(attribs.href ? { href: attribs.href } : {}), ...(attribs.target === "_blank" ? { target: "_blank" } : {}), rel: "noopener noreferrer nofollow" },
    }),
    ul: (tagName, attribs) => ({ tagName, attribs: (attribs["data-type"] === "taskList" ? { "data-type": "taskList" } : {}) as sanitizeHtml.Attributes }),
    li: (tagName, attribs) => ({
      tagName,
      attribs: (attribs["data-type"] === "taskItem" ? { "data-type": "taskItem", "data-checked": attribs["data-checked"] === "true" ? "true" : "false" } : {}) as sanitizeHtml.Attributes,
    }),
  },
  exclusiveFilter: (frame) => frame.tag === "img" && (!frame.attribs.src || (frame.attribs.src.startsWith("data:") && !/^data:image\/(png|jpe?g|gif|webp);base64,/i.test(frame.attribs.src))),
};

/** The doc's HTML as stored: only the editor's tags and attributes, safe to show anywhere. */
export function sanitizeDocHtml(html: string): string {
  // The editor always keeps an empty paragraph at the end to type into; it isn't stored.
  return sanitizeHtml(html ?? "", SANITIZE).trim().replace(/(?:<p><\/p>)+$/, "");
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };
function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/** Plain text of a doc (search, previews, word counts): one line per block, cells separated by tabs. */
export function docHtmlToText(html: string): string {
  const marked = (html ?? "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|h[1-6]|li|blockquote|pre|tr|div|table)>/gi, "\n")
    .replace(/<\/(td|th)>/gi, "\t")
    .replace(/<hr\s*\/?>/gi, "\n");
  const stripped = sanitizeHtml(marked, { allowedTags: [], allowedAttributes: {}, nonTextTags: ["style", "script", "textarea", "noscript", "title", "head"] });
  return decodeEntities(stripped)
    .replace(/\t+\n/g, "\n")
    .replace(/[ \t ]+\n/g, "\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
}

/** A short preview for lists. */
export function docSnippet(text: string, max = 160): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
}

const escapeHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// GitHub-flavoured Markdown; task lists become the editor's checklists.
const md = new Marked({ gfm: true, breaks: false });
md.use({
  renderer: {
    list(this: { parser: { parse: (t: Tokens.Generic[]) => string; parseInline: (t: Tokens.Generic[]) => string } }, token: Tokens.List) {
      if (!token.items.some((i) => i.task)) return false;
      const parser = this.parser;
      const taskItem = (item: Tokens.ListItem) => {
        // A task item's tokens start with the checkbox; the rest is its text.
        const tokens = item.tokens.filter((t) => t.type !== "checkbox");
        const inner = tokens.some((t) => t.type !== "text") ? parser.parse(tokens as Tokens.Generic[]) : `<p>${parser.parseInline(tokens.flatMap((t) => ("tokens" in t && t.tokens ? t.tokens : [t])) as Tokens.Generic[])}</p>`;
        return `<li data-type="taskItem" data-checked="${item.checked ? "true" : "false"}">${inner.replace(/^<p>\s+/, "<p>")}</li>`;
      };
      // A checklist can't hold plain bullets (nor a bullet list checkboxes): a mixed list becomes one list per run.
      const runs: Tokens.ListItem[][] = [];
      for (const item of token.items) {
        const last = runs[runs.length - 1];
        if (last && !!last[0]!.task === !!item.task) last.push(item);
        else runs.push([item]);
      }
      return runs
        .map((run) =>
          run[0]!.task
            ? `<ul data-type="taskList">${run.map(taskItem).join("")}</ul>`
            : (md.Parser.parse([{ ...token, items: run, raw: run.map((i) => i.raw).join("") } as Tokens.List]) as string),
        )
        .join("");
    },
  },
});

/** Markdown (GitHub style: tables, checklists, strikethrough) to the doc's HTML. */
export function markdownToDocHtml(markdown: string): string {
  // Marked puts a line break after every block; code is escaped, so ">\n<" only ever sits between tags.
  const html = (md.parse(markdown ?? "", { async: false }) as string).replace(/>\n+</g, "><");
  return sanitizeDocHtml(html);
}

/** Plain text (one paragraph per blank-line-separated block) to the doc's HTML. */
export function textToDocHtml(text: string): string {
  return (text ?? "")
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

/** The bits of turndown's DOM nodes the rules use (core has no DOM types). */
type El = {
  nodeName: string;
  parentNode: El | null;
  children: ArrayLike<El>;
  innerHTML: string;
  textContent: string | null;
  getAttribute(name: string): string | null;
  querySelector(selector: string): El | null;
  querySelectorAll(selector: string): ArrayLike<El>;
};
const el = (node: unknown) => node as El;

function turndown(): TurndownService {
  const td = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: "-", emDelimiter: "*", hr: "---" });
  td.addRule("strike", { filter: ["s", "del", "strike"] as never, replacement: (c) => (c.trim() ? `~~${c}~~` : c) });
  td.addRule("underline", { filter: ["u"], replacement: (c) => c });
  td.addRule("mark", { filter: ["mark"], replacement: (c) => (c.trim() ? `==${c}==` : c) });
  // "- item" / "1. item", with a paragraph inside an item kept tight.
  td.addRule("listItem", {
    filter: (node) => node.nodeName === "LI" && el(node).getAttribute("data-type") !== "taskItem",
    replacement: (content, node) => {
      const parent = el(node).parentNode;
      let prefix = "- ";
      if (parent?.nodeName === "OL") {
        const start = Number(parent.getAttribute("start") ?? 1) || 1;
        prefix = `${start + Array.prototype.indexOf.call(parent.children, node)}. `;
      }
      const text = content.replace(/^\n+/, "").replace(/\n+$/, "").replace(/\n/gm, `\n${" ".repeat(prefix.length)}`);
      return `${prefix}${text}\n`;
    },
  });
  td.addRule("taskItem", {
    filter: (node) => node.nodeName === "LI" && el(node).getAttribute("data-type") === "taskItem",
    replacement: (content, node) => {
      const checked = el(node).getAttribute("data-checked") === "true";
      const text = content.replace(/^\n+/, "").replace(/\n+$/, "").replace(/\n/gm, "\n  ");
      return `- [${checked ? "x" : " "}] ${text}\n`;
    },
  });
  td.addRule("table", {
    filter: ["table"],
    replacement: (_content, node) => {
      const cellMd = turndownCells();
      const rows = Array.from(el(node).querySelectorAll("tr")).map((tr) =>
        Array.from(tr.children)
          .filter((c) => c.nodeName === "TD" || c.nodeName === "TH")
          .map((c) => cellMd.turndown(c.innerHTML).replace(/\n+/g, "<br>").replace(/\|/g, "\\|").trim()),
      );
      if (!rows.length) return "";
      const width = Math.max(...rows.map((r) => r.length));
      const pad = (r: string[]) => [...r, ...Array(width - r.length).fill("")];
      const [head, ...body] = rows.map(pad);
      const line = (r: string[]) => `| ${r.join(" | ")} |`;
      return `\n\n${[line(head!), line(head!.map(() => "---")), ...body.map(line)].join("\n")}\n\n`;
    },
  });
  // Empty paragraphs the editor leaves are skipped rather than turned into stray blank lines.
  td.addRule("emptyParagraph", { filter: (node) => node.nodeName === "P" && !node.textContent?.trim() && !el(node).querySelector("img"), replacement: () => "\n" });
  return td;
}

let cellsTd: TurndownService | undefined;
function turndownCells(): TurndownService {
  cellsTd ??= turndown();
  return cellsTd;
}

let mainTd: TurndownService | undefined;
/** The doc as Markdown (what AI apps read): headings, lists, checklists, tables, links, images, quotes, code. */
export function docHtmlToMarkdown(html: string): string {
  mainTd ??= turndown();
  return mainTd.turndown(html || "").replace(/\n{3,}/g, "\n\n").trim();
}

/** A title from the content: the first heading, else the first line, else "Untitled document". */
export function titleFromDoc(html: string, fallback = "Untitled document"): string {
  const heading = /<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>/i.exec(html)?.[1];
  const first = docHtmlToText(heading ?? html).split("\n").find((l) => l.trim());
  return cleanDocTitle(first ?? "", fallback);
}

export function cleanDocTitle(title: string | null | undefined, fallback = "Untitled document"): string {
  const t = (title ?? "").replace(/\s+/g, " ").trim().slice(0, DOC_TITLE_MAX).trim();
  return t || fallback;
}
