/**
 * The visual blocks of a document's text (docs/DOCUMENTS.md "Visual blocks"): a ":::steps … :::" fence around ordinary
 * Markdown. Read once here for the web page (document-blocks.tsx) and the PDF (document-text.ts). Browser-safe.
 *
 * Forgiving on purpose, since people and AI apps type them: names in any case, a space after ":::", a missing closing
 * line, and one item a line ("Title | text") instead of "### Title". Unknown names stay as typed.
 */

export const DOCUMENT_BLOCKS = ["meta", "steps", "stats", "scope", "cards", "grid", "callout"] as const;
export type DocumentBlockName = (typeof DOCUMENT_BLOCKS)[number];

export type DocumentBlockItem = {
  /** The big figure (stats, callout) or the small line above the title (cards). */
  lead: string;
  title: string;
  /** Markdown. */
  text: string;
  /** The dark card. */
  highlight: boolean;
  /** Small captions under the card (steps). */
  notes: string[];
};
export type DocumentSegment =
  | { type: "text"; text: string }
  | { type: "meta"; rows: { label: string; value: string }[] }
  | { type: Exclude<DocumentBlockName, "meta">; items: DocumentBlockItem[]; start: number };

const OPEN = /^ {0,3}:{3,}\s*([a-z]+)\b(.*)$/i;
const CLOSE = /^ {0,3}:{3,}\s*$/;
const FENCE = /^ {0,3}(```|~~~)/;
const HEADING = /^ {0,3}#{1,6}\s+(.*?)\s*#*\s*$/;
const BULLET = /^\s*(?:[-*+•]|\d{1,3}[.)])\s+/;
const HIGHLIGHT = /\s*\{(?:highlight|dark)\}\s*/gi;

const opens = (line: string) => {
  const m = OPEN.exec(line);
  const name = m?.[1]!.toLowerCase() as DocumentBlockName | undefined;
  return name && DOCUMENT_BLOCKS.includes(name) ? { name, options: m![2]! } : null;
};
/** A title is plain text: bold, italic and code signs around words go. */
const plain = (s: string) => s.replace(/(\*\*|__|`)(.+?)\1/g, "$2").replace(/(^|[^\w*])\*([^*\s][^*]*)\*(?!\w)/g, "$1$2").replace(/\\([|:*_#{}])/g, "$1").trim();
const parts = (s: string) => s.split(/(?<!\\)\|/).map((x) => x.trim());

/** A document's text cut into plain stretches and blocks, in order. */
export function documentSegments(source: string | null | undefined): DocumentSegment[] {
  const lines = (source ?? "").replace(/\r\n?/g, "\n").split("\n");
  const out: DocumentSegment[] = [];
  let text: string[] = [];
  let block: { name: DocumentBlockName; options: string; lines: string[] } | null = null;
  let code: string | null = null;
  const flushText = () => {
    if (text.some((l) => l.trim())) out.push({ type: "text", text: text.join("\n").replace(/^\n+|\n+$/g, "") });
    text = [];
  };
  const flushBlock = () => {
    if (block) out.push(...readBlock(block.name, block.options, block.lines));
    block = null;
  };
  lines.forEach((line, i) => {
    const fence = FENCE.exec(line)?.[1] ?? null;
    if (fence && (!code || code === fence)) code = code ? null : fence;
    if (!code && !fence) {
      const open = opens(line);
      if (open) {
        flushBlock();
        flushText();
        block = { ...open, lines: [] };
        return;
      }
      if (block && CLOSE.test(line)) return flushBlock();
      // Never closed: a new section of the document ends it.
      if (block && /^ {0,3}#{1,2}\s/.test(line) && !lines[i - 1]?.trim() && block.lines.some((l) => l.trim())) flushBlock();
    }
    (block ? block.lines : text).push(line);
  });
  flushBlock();
  flushText();
  return out;
}

function readBlock(name: DocumentBlockName, options: string, lines: string[]): DocumentSegment[] {
  if (name === "meta") {
    const rows: { label: string; value: string }[] = [];
    for (const raw of lines) {
      const line = raw.replace(/^\s*[-*+•]\s+/, "").trim();
      if (!line || /^[|\s:-]+$/.test(line)) continue;
      const m = /^\|?\s*(\*\*[^*]+?:?\*\*|[^:|]{1,60}?)\s*[:|]\s*(.*?)\s*\|?$/.exec(line);
      if (m) rows.push({ label: plain(m[1]!).replace(/:$/, ""), value: m[2]! });
      else if (rows.length) rows[rows.length - 1]!.value += `${rows[rows.length - 1]!.value ? "\n" : ""}${line}`;
      else rows.push({ label: "", value: line });
    }
    // A merge field with nothing in it leaves its row out.
    const filled = rows.filter((r) => r.value.trim());
    return filled.length ? [{ type: "meta", rows: filled }] : [];
  }

  const items: DocumentBlockItem[] = [];
  const before: string[] = [];
  const add = (heading: string) => {
    const cells = parts(heading.replace(HIGHLIGHT, " ").trim());
    const led = name === "stats" || name === "callout" || name === "cards";
    let lead = "";
    let title = cells[0] ?? "";
    let rest = cells.slice(1);
    if (led && cells.length > 1) [lead, title, rest] = [cells[0]!, cells[1]!, cells.slice(2)];
    else if ((name === "stats" || name === "callout") && title.length <= 10 && /\d/.test(title)) [lead, title] = [title, ""];
    items.push({ lead: plain(lead), title: plain(title), text: rest.filter(Boolean).join("\n\n"), highlight: /\{(highlight|dark)\}/i.test(heading), notes: [] });
  };
  const more = (line: string) => {
    const item = items[items.length - 1];
    if (!item) before.push(line);
    else if (/^\s*\^\s+\S/.test(line)) item.notes.push(plain(line.replace(/^\s*\^\s+/, "")));
    else item.text += `${item.text ? "\n" : ""}${line}`;
  };
  if (lines.some((l) => HEADING.test(l))) {
    for (const line of lines) {
      const h = HEADING.exec(line);
      if (h) add(h[1]!);
      else more(line);
    }
  } else if (name === "callout") {
    const [first = "", ...rest] = lines.filter((l, i) => l.trim() || i);
    if (parts(first).length > 1) {
      add(first);
      rest.forEach(more);
    } else items.push({ lead: "", title: "", text: lines.join("\n"), highlight: false, notes: [] });
  } else {
    // One item a line. Bullets are the items, or belong to the line above them if the block starts with a plain line.
    const bullets = BULLET.test(lines.find((l) => l.trim()) ?? "");
    for (const line of lines) {
      if (!line.trim()) continue;
      if (/^\s*\^\s+\S/.test(line) || (!bullets && BULLET.test(line)) || (bullets && /^\s{2,}/.test(line))) more(line);
      else add(line.replace(BULLET, ""));
    }
  }
  const shown = items.map((i) => ({ ...i, text: i.text.trim() })).filter((i) => i.lead || i.title || i.text);
  const start = Math.min(999, Math.max(1, Number(/\bstart\s*=\s*"?(\d{1,3})/i.exec(options)?.[1]) || 1));
  return [
    ...(before.some((l) => l.trim()) ? [{ type: "text" as const, text: before.join("\n").trim() }] : []),
    ...(shown.length ? [{ type: name, items: shown, start }] : []),
  ];
}

/** Whether a text has this block. */
export const hasDocumentBlock = (text: string | null | undefined, name: DocumentBlockName) => documentSegments(text).some((s) => s.type === name);

/** Items side by side: up to 4 steps, 3 figures, 2 cards; more go on to the next row. */
export function blockRows<T>(type: "steps" | "stats" | "cards", items: T[]): T[][] {
  const n = items.length;
  const per = type === "cards" ? 2 : type === "stats" ? (n === 4 ? 2 : 3) : n <= 4 ? 4 : n === 5 || n === 6 || n === 9 ? 3 : 4;
  return Array.from({ length: Math.ceil(n / per) }, (_, i) => items.slice(i * per, (i + 1) * per));
}
/** "01". */
export const blockNumber = (n: number) => String(n).padStart(2, "0");

/** A subtitle's pieces, the client's name (or what's between ** or *) in the accent colour. */
export function subtitleRuns(subtitle: string | null | undefined, names: (string | null | undefined)[]): { text: string; accent: boolean }[] {
  const text = (subtitle ?? "").trim();
  if (!text) return [];
  const cut = (at: number, length: number, inner: string) =>
    [
      { text: text.slice(0, at), accent: false },
      { text: inner, accent: true },
      { text: text.slice(at + length), accent: false },
    ].filter((r) => r.text);
  const marked = /(\*\*?)([^*]+)\1/.exec(text);
  if (marked) return cut(marked.index, marked[0].length, marked[2]!);
  for (const name of names) {
    const n = name?.trim();
    const at = n ? text.toLowerCase().indexOf(n.toLowerCase()) : -1;
    if (n && at >= 0) return cut(at, n.length, text.slice(at, at + n.length));
  }
  return [{ text, accent: false }];
}

// ── For the editor and AI apps ──────────────────────────────────────────────────────────────────────────────────

/** Ready-made blocks the editor inserts. */
export const DOCUMENT_BLOCK_SNIPPETS: { name: DocumentBlockName; label: string; hint: string; text: string }[] = [
  { name: "meta", label: "Details", hint: "Prepared for, service, market…", text: ":::meta\nPrepared for: {{contact.name}}\nPrepared by: {{location.name}}\nService: End-to-end funnel\nMarket: India\n:::" },
  { name: "steps", label: "Steps", hint: "2 to 4 cards with arrows", text: ":::steps\n### Meta ads\nIndia only\n### Low-ticket course\nSells in volume\n### Community\nWeekly calls and emails\n### High-ticket programme {highlight}\nThe most committed buyers upgrade\n^ EARLY: 1-to-1 sales calls\n:::" },
  { name: "stats", label: "Figures", hint: "2 or 3 big numbers", text: ":::stats\n### 2x+ | ROAS on the course\nMinimum target return on ad spend.\n### 8%+ | Upsell into high ticket\nShare of buyers who upgrade.\n:::" },
  { name: "scope", label: "Scope", hint: "Numbered rows with bullets", text: ":::scope\n### Strategy\n- Define the audience and niche\n- Set the messaging and angles\n### Funnel build\n- Sales page, checkout and thank-you page\n:::" },
  { name: "cards", label: "Two cards", hint: "Options or stages side by side", text: ":::cards\n### STAGE 1 | One-to-one sales calls\n- Used while the community is small\n### STAGE 2 | One-to-many selling\n- One live session sells to many\n:::" },
  { name: "grid", label: "Grid", hint: "Short points in two columns", text: ":::grid\n### Funnels and pages\nSales pages, checkout and thank-you pages\n### Course portal\nHosts your course and tracks progress\n### Community\nPosts, discussions and calls\n### CRM\nEvery lead in one pipeline\n:::" },
  { name: "callout", label: "Callout", hint: "One big figure, full width", text: ":::callout\n### 14 | working days to build and launch\nMonday to Friday only.\n:::" },
];

/** The block syntax in full, for AI apps (MCP tool descriptions, "Write with AI"). */
export const DOCUMENT_BLOCK_GUIDE = `Text is Markdown (## headings, **bold**, - lists, 1. lists, tables, > quotes) plus visual blocks. A block starts with a line ":::name" and ends with a line ":::". Leave a blank line around it. Items start with "### ". Merge fields such as {{contact.name}} and {{location.name}} work anywhere, blocks included. In any block, a line starting with "^ " is a small note under the card (steps) or the block. The blocks:
- meta: a details table, one "Label: value" per line.
:::meta
Prepared for: {{contact.name}}
Market: India
:::
- steps: 2 to 4 numbered cards joined by arrows. "### Title", then a short line. {highlight} after a title makes that card dark; "^ caption" puts a small caption under the card.
:::steps
### Meta ads
India only
### High-ticket programme {highlight}
Target 8%+ of buyers upgrade
^ EARLY: 1-to-1 sales calls
:::
- stats: 2 or 3 big figures. "### Figure | Label", then a short explanation.
:::stats
### 2x+ | ROAS on the course
Minimum target return on ad spend.
### 8%+ | Upsell into high ticket
Share of buyers who upgrade.
:::
- scope: full-width rows numbered 01, 02… "### Title", then "- " bullets. ":::scope start=6" goes on from an earlier block.
:::scope
### Offer strategy
- Define the audience and niche
- Price the course
:::
- cards: 2 cards side by side. "### SMALL LINE | Title" (or just "### Title"), then bullets.
:::cards
### STAGE 1 | One-to-one sales calls
- Used while the community is small
### STAGE 2 | One-to-many selling
- One live session sells to many
:::
- grid: short points in 2 columns. "### Title", then one line.
:::grid
### Funnels and pages
Sales pages and checkout
### Course portal
Hosts your course
:::
- callout: a full-width banner. "### Figure | Heading" (or just "### Heading"), then one line.
:::callout
### 14 | working days to build and launch
Monday to Friday only.
:::
Don't nest blocks, don't put "## " headings inside one, and don't list prices in the text: they belong in the line items.`;

/** Whether a proposal's text opens with a sentence or two that can stand a little larger, right away or under its first heading. */
export function hasLead(text: string | null | undefined): boolean {
  const first = documentSegments(text).find((s) => s.type === "text");
  const p = first?.type === "text" ? first.text.split(/\n\s*\n/).map((x) => x.replace(/^(\s*#{1,2}\s.*\n?)+/, "").trim()).find(Boolean) : undefined;
  return Boolean(p && p.length >= 60 && p.length <= 420 && !/^([#>|`~-]|[*+•]\s|\d+[.)]\s)/.test(p) && !p.includes("\n"));
}
