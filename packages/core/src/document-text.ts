import { docBlocks, measurePdf, pdfCheckbox, pdfRuns, type Block } from "./doc-export";
import { blockNumber, blockRows, documentSegments, type DocumentBlockItem, type DocumentSegment } from "./document-blocks";
import { textMarkdownToHtml } from "./doc-format";
import type { DocumentPalette } from "./document-look";

/**
 * A document's text (Markdown or plain, with visual blocks; docs/DOCUMENTS.md "Formatting") for its PDF. The web page
 * shows the same (apps/web/src/components/billing-doc/document-blocks.tsx).
 */

type Content = Record<string, unknown>;

/** The editorial style's own fonts (`fonts`; the whole PDF uses Roboto if its text needs signs they lack) and colours. */
export type PdfTheme = DocumentPalette & { fonts?: boolean };

const HEADING = [0, 15, 13, 11.5, 10.5] as const;
const RULE = "#d9dce1";
const NONE = { hLineWidth: () => 0, vLineWidth: () => 0, paddingLeft: () => 0, paddingRight: () => 0, paddingTop: () => 0, paddingBottom: () => 0 };

/** Titles in Poppins (its lines are naturally 1.5 high, so that's taken off), or bold Roboto. */
export const pdfBold = (c: PdfTheme, fontSize: number, line = 1.2): Content => (c.fonts ? { font: "Poppins", bold: true, fontSize, lineHeight: line / 1.5 } : { bold: true, fontSize, lineHeight: line / 1.17 });
export const pdfMedium = (c: PdfTheme, fontSize: number, line = 1.38): Content => (c.fonts ? { font: "PoppinsMedium", bold: false, fontSize, lineHeight: line / 1.5 } : { bold: true, fontSize, lineHeight: line / 1.17 });

/** The editorial style's section heading: bold, with a short accent bar under it. */
export const pdfSectionHeading = (c: PdfTheme, text: unknown, first: boolean, fontSize = 15.5): Content => ({
  stack: [{ text, ...pdfBold(c, fontSize), color: c.ink }, { canvas: [{ type: "rect", x: 0, y: 0, w: 52, h: 2.2, color: c.accent }], margin: [0, 6.5, 0, 9] }],
  margin: [0, first ? 0 : 17, 0, 0],
});

/**
 * Rounded panels need their height before they're drawn: the content is built once to collect what's inside them,
 * those pieces are measured in a first pass (measurePdf), and the content is built again with the heights.
 */
export class PdfPanels {
  readonly pieces: { content: Content; width: number }[] = [];
  private at = 0;
  /** The size of the text around the panels: pieces are measured and drawn in it. */
  base: Content = {};
  constructor(private readonly heights: number[] | null = null) {}
  height(content: Content, width: number): number {
    if (this.heights) return this.heights[this.at++] ?? 0;
    this.pieces.push({ content: { stack: [content], ...this.base }, width });
    return 0;
  }
  static async build(make: (panels: PdfPanels) => Content[], style: Content): Promise<Content[]> {
    const draft = new PdfPanels();
    const content = make(draft);
    return draft.pieces.length ? make(new PdfPanels(await measurePdf(draft.pieces.map((p) => ({ ...p, content: cleanPdfText(p.content) })), style))) : content;
  }
}

type Panel = { width: number; content: Content; fill: string; line?: string };
/** Taller than this it couldn't be sure of fitting on a page: square boxes that may break across pages instead. */
const PANEL_MAX = 600;

/** A solid arrowhead out of thin lines: pdfmake moves a polygon's points again every time it lays the pages out anew. */
const arrowHead = (tip: number, y: number, lineColor: string): Content[] =>
  Array.from({ length: 11 }, (_, i) => {
    const x = tip - 0.25 - i * 0.5;
    const half = ((i + 0.5) * 4) / 11;
    return { type: "line", x1: x, x2: x, y1: y - half, y2: y + half, lineWidth: 0.6, lineColor };
  });

/** Boxes side by side, all as tall as the tallest, on one page. */
function panelRow(p: PdfPanels, cells: Panel[], o: { gap?: number; padX?: number; padY?: number; radius?: number; arrow?: string; margin: number[] }): Content {
  const { gap = 0, padX = 12, padY = 12, radius = 4 } = o;
  const inner = (x: Panel) => x.width - 2 * padX;
  const tallest = Math.max(...cells.map((x) => p.height(x.content, inner(x))));
  const h = tallest + 2 * padY;
  if (h > PANEL_MAX) {
    return {
      table: { widths: cells.flatMap((x, n) => [...(n ? [gap] : []), inner(x)]), body: [cells.flatMap((x, n) => [...(n ? [{ text: "" }] : []), { ...x.content, fillColor: x.fill }])] },
      layout: { ...NONE, paddingLeft: (i: number) => (i % 2 ? 0 : padX), paddingRight: (i: number) => (i % 2 ? 0 : padX), paddingTop: () => padY, paddingBottom: () => padY },
      margin: o.margin,
    };
  }
  const shapes: Content[] = [];
  let x = 0;
  for (const [n, cell] of cells.entries()) {
    if (n && o.arrow) {
      const [from, to, y] = [x - gap + 4, x - 4, h / 2];
      shapes.push({ type: "line", x1: from, y1: y, x2: to - 4, y2: y, lineWidth: 1.4, lineColor: o.arrow }, ...arrowHead(to, y, o.arrow));
    }
    shapes.push({ type: "rect", x: x + 0.4, y: 0.4, w: cell.width - 0.8, h: h - 0.8, r: radius, color: cell.fill, lineColor: cell.line ?? cell.fill, lineWidth: 0.8 });
    x += cell.width + gap;
  }
  return {
    unbreakable: true,
    margin: o.margin,
    stack: [
      { canvas: shapes, margin: [0, 0, 0, -h] },
      { columns: cells.map((cell) => ({ width: inner(cell), stack: [cell.content] })), columnGap: gap + 2 * padX, margin: [padX, padY, 0, h - padY - tallest] },
    ],
  };
}

const textLength = (blocks: Block[]): number =>
  blocks.reduce((n, b) => n + (b.t === "p" ? b.runs.reduce((a, r) => a + r.text.length, 0) : b.t === "code" ? b.text.length : b.t === "quote" ? textLength(b.blocks) : b.t === "list" ? b.items.reduce((a, i) => a + textLength(i.blocks), 0) : 0), 0);

/** `top`: not inside a list, table or callout, where a heading may start a new page (see keepHeadings). */
function toPdf(blocks: Block[], c: PdfTheme, width: number, top: boolean): Content[] {
  const out: Content[] = [];
  const editorial = c.style === "editorial";
  blocks.forEach((b, n) => {
    const last = n === blocks.length - 1;
    const after = (space: number) => (last && !top ? 0 : space);
    if (b.t === "p" && b.level && editorial) {
      const text = pdfRuns(b.runs);
      if (b.level <= 2 && top) out.push({ ...pdfSectionHeading(c, text, !out.length, b.level === 1 ? 18 : 15.5), headlineLevel: 1 });
      else out.push({ text, ...(b.level === 4 ? { bold: true, fontSize: 10.5 } : pdfMedium(c, 12)), color: c.ink, alignment: b.align, margin: [0, n ? 8 : 0, 0, 4], ...(top ? { headlineLevel: 1 } : {}) });
    } else if (b.t === "p" && b.level) {
      const text: Content = { text: pdfRuns(b.runs), bold: true, fontSize: HEADING[b.level], color: b.level <= 2 ? c.ink : undefined, alignment: b.align };
      const above = n ? 8 : 0;
      if (b.level <= 2 && top) out.push({ stack: [{ ...text, margin: [0, 0, 0, 3] }, { canvas: [{ type: "line", x1: 0, y1: 0, x2: width, y2: 0, lineWidth: 0.75, lineColor: c.line }] }], margin: [0, above, 0, 7], headlineLevel: 1 });
      else out.push({ ...text, margin: [0, above, 0, b.level <= 2 ? 3 : 4], ...(top ? { headlineLevel: 1 } : {}) });
    } else if (b.t === "p") out.push({ text: pdfRuns(b.runs), alignment: b.align, margin: [0, 0, 0, after(6)] });
    else if (b.t === "quote")
      out.push({
        table: { widths: ["*"], body: [[{ stack: toPdf(b.blocks, c, width - 24, false), fillColor: c.tint }]] },
        layout: { hLineWidth: () => 0, vLineWidth: (i: number) => (i === 0 ? 2.5 : 0), vLineColor: () => c.accent, paddingLeft: () => 12, paddingRight: () => 12, paddingTop: () => 8, paddingBottom: () => 8 },
        margin: [0, 3, 0, after(10)],
      });
    else if (b.t === "code") out.push({ table: { widths: ["*"], body: [[{ text: b.text, fontSize: 9, preserveLeadingSpaces: true, fillColor: "#f3f4f6" }]] }, layout: "noBorders", margin: [0, 2, 0, after(8)] });
    else if (b.t === "hr") out.push({ canvas: [{ type: "line", x1: 0, y1: 0, x2: width, y2: 0, lineWidth: 0.75, lineColor: RULE }], margin: [0, 7, 0, 11] });
    else if (b.t === "list") {
      const items = b.items.map((i, k) => ({ stack: toPdf(i.blocks, c, width - 20, false), margin: [0, 0, 0, editorial ? (k === b.items.length - 1 && !top ? 0 : 3.2) : 2.5] }));
      if (b.kind === "task") out.push({ stack: b.items.map((i, k) => ({ columns: [{ svg: pdfCheckbox(!!i.checked), width: 10, margin: [0, 1, 0, 0] }, { ...items[k]!, width: "*" }], columnGap: 6 })), margin: [0, 0, 0, after(6)] });
      else if (b.kind === "number") out.push({ ol: items, start: b.start, markerColor: c.ink, margin: [0, 0, 0, after(6)] });
      else out.push({ ul: items, markerColor: c.ink, margin: [0, 0, 0, after(6)] });
    } else if (b.t === "table") {
      const columns = Math.max(...b.rows.map((r) => r.cells.length));
      const body = b.rows.map((r) =>
        Array.from({ length: columns }, (_, i) => {
          const cell = r.cells[i];
          return { stack: cell ? toPdf(cell.blocks, c, width / columns - 12, false) : [], ...(r.header ? { bold: true, color: c.ink, fillColor: c.tint } : {}) };
        }),
      );
      out.push({
        // A row stays on one page, unless a cell is so long that it might not fit on one.
        table: { widths: Array.from({ length: columns }, () => "*"), headerRows: b.rows[0]?.header ? 1 : 0, keepWithHeaderRows: 1, dontBreakRows: b.rows.every((r) => r.cells.every((x) => textLength(x.blocks) < 800)), body },
        layout: { hLineWidth: () => 0.5, vLineWidth: () => 0, hLineColor: () => RULE, paddingLeft: () => 6, paddingRight: () => 6, paddingTop: () => 5, paddingBottom: () => 5 },
        fontSize: 9.5,
        margin: [0, 3, 0, after(12)],
      });
    }
  });
  return out;
}

const markdown = (text: string, c: PdfTheme, width: number, top = false) => toPdf(docBlocks(textMarkdownToHtml(text)), c, width, top);
const caption = (c: PdfTheme, notes: string[], margin: number[]): Content => ({ stack: notes.map((text) => ({ text, margin: [0, 0, 0, 2] })), fontSize: 8.5, color: c.muted, margin });
const notesOf = (items: DocumentBlockItem[]) => items.flatMap((i) => i.notes);

/** One block. Pieces marked `whole` stay on one page, and with the heading above them (joinHeadings). */
function blockPdf(b: Exclude<DocumentSegment, { type: "text" }>, c: PdfTheme, width: number, p: PdfPanels): Content[] {
  if (b.type === "meta") {
    const labels = Math.min(120, width * 0.26);
    const table: Content = {
      table: {
        widths: [labels - 12, width - labels - 12],
        body: b.rows.map((r) => [{ text: r.label.toUpperCase(), bold: true, fontSize: 7.8, lineHeight: 1.15, color: c.muted, margin: [0, 1.9, 0, 0] }, { stack: markdown(r.value, c, width - labels), color: c.dark, fontSize: 10 }]),
      },
      layout: { hLineWidth: (i: number, node: { table: { body: unknown[] } }) => (i === 0 || i === node.table.body.length ? 0 : 0.6), vLineWidth: () => 0, hLineColor: () => c.stoneLine, paddingLeft: (i: number) => (i ? 0 : 12), paddingRight: (i: number) => (i ? 12 : 0), paddingTop: () => 6, paddingBottom: () => 5 },
    };
    return [{ ...panelRow(p, [{ width, content: table, fill: c.stone }], { padX: 0, padY: 4, margin: [0, 3, 0, 8] }), whole: true }];
  }

  const text = (i: DocumentBlockItem, w: number, extra: Content = {}, theme = c): Content[] => (i.text ? [{ stack: markdown(i.text, theme, w), ...extra }] : []);
  const quiet = { fontSize: 8.8, lineHeight: 1.2, color: c.muted, margin: [0, 2.5, 0, 0] };

  if (b.type === "steps") {
    const gap = 20;
    let n = 0;
    return blockRows("steps", b.items).flatMap((row, k, rows) => {
      const per = rows[0]!.length;
      const w = (width - gap * (per - 1)) / per;
      const cells = row.map((i): Panel => {
        const theme: PdfTheme = i.highlight ? { ...c, ink: "#ffffff", muted: "#cfccc6" } : c;
        const number = blockNumber(b.start + n++);
        return {
          width: w,
          fill: i.highlight ? c.dark : c.stone,
          line: i.highlight ? c.dark : c.stoneLine,
          content: { stack: [{ text: number, ...pdfBold(c, 8.8), color: i.highlight ? c.onDark : c.figure, margin: [0, 0, 0, 3] }, ...(i.title ? [{ text: i.title, ...pdfMedium(c, per > 3 ? 9.8 : 10.8), color: i.highlight ? "#ffffff" : c.dark }] : []), ...text(i, w - 22, { ...quiet, fontSize: 8.3, color: theme.muted }, theme)] },
        };
      });
      const notes = row.some((i) => i.notes.length);
      const last = k === rows.length - 1;
      const cards = panelRow(p, cells, { gap, padX: 11, padY: 11, radius: 8, arrow: c.accent, margin: [0, 3, 0, notes ? 5 : last ? 12 : 9] });
      if (!notes) return [{ ...cards, whole: true }];
      const captions = { columns: row.map((i) => ({ width: w, stack: i.notes.map((t) => ({ text: t, bold: true, margin: [0, 0, 0, 2.5] })) })), columnGap: gap, fontSize: 7.8, lineHeight: 1.15, color: c.muted, margin: [0, 0, 0, 12] };
      return [{ unbreakable: true, whole: true, stack: [{ ...cards, unbreakable: undefined }, captions] }];
    });
  }

  if (b.type === "stats" || b.type === "cards") {
    const gap = 17;
    const rows = blockRows(b.type, b.items);
    const notes = notesOf(b.items);
    const out: Content[] = rows.map((row, k) => {
      const w = (width - gap * (rows[0]!.length - 1)) / rows[0]!.length;
      const inner = w - 24;
      const cells = row.map((i): Panel =>
        b.type === "stats"
          ? { width: w, fill: c.soft, content: { stack: [...(i.lead ? [{ text: i.lead, ...pdfBold(c, i.lead.length > 9 ? 17 : 26, 1.1), color: c.figure, margin: [0, 0, 0, 5] }] : []), ...(i.title ? [{ text: i.title, ...pdfMedium(c, 11.2), color: c.dark }] : []), ...text(i, inner, quiet)] } }
          : { width: w, fill: c.stone, line: c.stoneLine, content: { stack: [...(i.lead ? [{ text: i.lead.toUpperCase(), bold: true, fontSize: 7.8, lineHeight: 1.15, color: c.muted, margin: [0, 0, 0, 2.5] }] : []), ...(i.title ? [{ text: i.title, ...pdfMedium(c, 11.8), color: c.dark, margin: [0, 0, 0, 3] }] : []), ...text(i, inner)] } },
      );
      return { ...panelRow(p, cells, { gap, margin: [0, 3, 0, k === rows.length - 1 ? (notes.length ? 6 : 12) : gap - 6] }), whole: true };
    });
    return notes.length ? [...out, caption(c, notes, [0, 0, 0, 10])] : out;
  }

  if (b.type === "callout") {
    const i = b.items[0]!;
    const figure: Content = { text: i.lead, ...pdfBold(c, i.lead.length > 5 ? 17 : 26, 1.1), color: c.figure, alignment: "center" };
    const [left, inner] = [i.lead ? 78 : 0, width - 24 - (i.lead ? 78 : 0)];
    const words: Content = { stack: [...(i.title ? [{ text: i.title, ...pdfMedium(c, 12.2), color: c.dark }] : []), ...b.items.flatMap((x, k) => [...(k && (x.lead || x.title) ? [{ text: [x.lead, x.title].filter(Boolean).join(" "), ...pdfMedium(c, 11), color: c.dark, margin: [0, 6, 0, 0] }] : []), ...text(x, inner, { ...quiet, ...(i.title || i.lead ? {} : { fontSize: 10.2, color: c.dark, margin: [0, 0, 0, 0] }) })])] };
    const [a, z] = i.lead ? [p.height({ ...figure }, left), p.height({ stack: [words] }, inner)] : [0, 0];
    const middle = (own: number) => [0, Math.max(0, (Math.max(a, z) - own) / 2), 0, 0];
    const content: Content = i.lead ? { columns: [{ width: left, stack: [figure], margin: middle(a) }, { width: inner, stack: [words], margin: middle(z) }] } : words;
    const notes = notesOf(b.items);
    return [{ ...panelRow(p, [{ width, content, fill: c.soft }], { margin: [0, 3, 0, notes.length ? 6 : 12] }), whole: true }, ...(notes.length ? [caption(c, notes, [0, 0, 0, 10])] : [])];
  }

  const line = { hLineColor: () => c.stoneLine, vLineWidth: () => 0 };
  if (b.type === "scope") {
    const number = 40;
    const row = (i: DocumentBlockItem, n: number) => [
      { text: blockNumber(b.start + n), ...pdfBold(c, 11.6), color: c.figure },
      { stack: [...(i.title ? [{ text: i.title, ...pdfMedium(c, 11.8), color: c.dark, margin: [0, 0, 0, 4.5] }] : []), ...text(i, width - number), ...(i.notes.length ? [caption(c, i.notes, [0, 3, 0, 0])] : [])] },
    ];
    const rows = (items: DocumentBlockItem[], from: number, first: boolean, last: boolean): Content => ({
      table: { widths: [number, "*"], dontBreakRows: items.every((i) => i.text.length < 1500), body: items.map((i, k) => row(i, from + k)) },
      layout: { ...NONE, ...line, hLineWidth: (k: number) => (k < items.length ? 0.6 : 0), paddingTop: () => 9, paddingBottom: () => 8 },
      margin: [0, first ? 5 : 0, 0, last ? 10 : 0],
    });
    // The first row on its own, so that the heading above can stay with it.
    return [{ ...rows(b.items.slice(0, 1), 0, true, b.items.length === 1), whole: b.items[0]!.text.length < 1500 }, ...(b.items.length > 1 ? [rows(b.items.slice(1), 1, false, true)] : [])];
  }

  // Grid
  const gap = 17;
  const cell = (i: DocumentBlockItem | undefined, n: number): Content =>
    i ? { stack: [...(i.title ? [{ text: i.title, bold: true, fontSize: 10.2, lineHeight: 1.15, color: c.dark }] : []), ...text(i, (width - gap) / 2, { ...quiet, margin: [0, 2, 0, 0] })], border: [false, n > 1, false, false] } : { text: "", border: [false, false, false, false] };
  const body: Content[][] = [];
  for (let n = 0; n < b.items.length; n += 2) body.push([cell(b.items[n], n), { text: "", border: [false, false, false, false] }, cell(b.items[n + 1], n + 1)]);
  const notes = notesOf(b.items);
  return [
    { table: { widths: ["*", gap, "*"], dontBreakRows: true, body }, layout: { ...NONE, ...line, hLineWidth: () => 0.6, paddingTop: (i: number) => (i ? 8 : 2), paddingBottom: () => 6.5 }, margin: [0, 3, 0, 8], whole: body.length <= 6, unbreakable: body.length <= 6 },
    ...(notes.length ? [caption(c, notes, [0, 0, 0, 10])] : []),
  ];
}

const short = (node: Content | undefined) => Array.isArray(node?.text) && !node.headlineLevel && (node.text as { text?: string }[]).reduce((n, r) => n + (r.text?.length ?? 0), 0) < 450;
/** A block that stays on one page takes the heading above it along, with up to 2 short paragraphs between them. */
function joinHeadings(nodes: Content[]): Content[] {
  const out: Content[] = [];
  for (const { whole, ...node } of nodes) {
    let at = out.length;
    if (whole) while (at > 0 && out.length - at < 2 && short(out[at - 1])) at--;
    const first = at - 1;
    if (!whole || !out[first]?.headlineLevel) {
      out.push(node);
      continue;
    }
    const kept = out.splice(first).map((n) => ({ ...n, headlineLevel: undefined }));
    out.push({ unbreakable: true, stack: [...kept, { ...node, unbreakable: undefined }] });
  }
  return out;
}

/** `panels`: measures the rounded blocks (PdfPanels.build). `lead`: the opening paragraph a little larger. `base`: the text's size and line height. */
export function documentTextPdf(text: string, palette: PdfTheme, width = 515, { panels = new PdfPanels(), lead = false, base = {} }: { panels?: PdfPanels; lead?: boolean; base?: Content } = {}): Content[] {
  panels.base = base;
  const nodes: Content[] = [];
  let opening = lead;
  for (const s of documentSegments(text)) {
    if (s.type !== "text") nodes.push(...blockPdf(s, palette, width, panels));
    else {
      const own = markdown(s.text, palette, width, true);
      const first = opening ? own.find((n) => Array.isArray(n.text) && !n.headlineLevel) : undefined;
      if (first) Object.assign(first, { fontSize: 11.6, margin: [0, 0, 0, 8] });
      // Space above a heading that isn't at the very top.
      if (nodes.length && own[0]?.headlineLevel) own[0].margin = palette.style === "editorial" ? [0, 15, 0, 0] : [0, 8, 0, 7];
      nodes.push(...own);
      opening = false;
    }
  }
  return joinHeadings(nodes);
}

/** A4's height without the bottom margin, less room for a heading and the first lines or table row under it. */
const lastHeadingTop = (bottom: number) => 842 - bottom - 85;
/** pdfmake's pageBreakBefore: a heading at the very bottom of a page moves to the next one, with what it's about. */
export const keepHeadings = (node: { headlineLevel?: number; startPosition: { top: number } }, bottom = 48) => Boolean(node.headlineLevel) && node.startPosition.top > lastHeadingTop(bottom);

const GLYPHS: [RegExp, string][] = [
  [/[\u2713\u2714\u2705\u2611]\ufe0f?/g, "\u221a"],
  [/[\u2717\u2718\u274c\u274e]\ufe0f?/g, "\u00d7"],
  [/[\u25aa\u25e6\u2023\u25b8\u25ba\u27a4\u2b50\u2605]\ufe0f?/g, "\u2022"],
  [/[\u200b-\u200d\ufeff\u00ad]/g, ""],
  [/[\u2000-\u200a\u202f]/g, "\u00a0"],
  [/[\u2010-\u2012]/g, "-"],
  [/\s*[\u2192\u21d2\u27a1]\ufe0f?\s*/g, " \u203a "],
];
/** The PDF's font has no emoji, ticks or arrows (they print as empty boxes): close signs instead, emoji left out. */
export const pdfText = (s: string) =>
  GLYPHS.reduce((t, [from, to]) => t.replace(from, to), s).replace(/(?![\u00a9\u00ae\u2122\u203c])[\p{Extended_Pictographic}\u{1f1e6}-\u{1f1ff}\u{1f3fb}-\u{1f3ff}\ufe0f\u200d\u20e3]+ ?/gu, "");

/** Every text in a pdfmake content tree through pdfText. */
export function cleanPdfText<T>(node: T): T {
  if (typeof node === "string") return pdfText(node) as T;
  if (Array.isArray(node)) return node.map(cleanPdfText) as T;
  if (!node || typeof node !== "object") return node;
  const out: Record<string, unknown> = { ...(node as Record<string, unknown>) };
  for (const key of ["text", "stack", "columns", "ul", "ol"]) if (key in out) out[key] = cleanPdfText(out[key]);
  const table = out.table as { body?: unknown } | undefined;
  if (table?.body) out.table = { ...table, body: cleanPdfText(table.body) };
  return out as T;
}

/** The signs the editorial fonts have (Latin; the subsets of Poppins and Fira Sans in common). Tabs and line breaks aren't drawn. */
const BRAND_SIGNS = /^[\t\n\r\u0020-\u007e\u00a0-\u0107\u010a-\u011b\u011e-\u0123\u0128-\u0131\u0136\u0137\u0139-\u0148\u014c-\u015b\u015e-\u0165\u0168-\u017e\u0218-\u021b\u02c6\u02da\u02dc\u2013\u2014\u2018-\u201a\u201c-\u201e\u2020-\u2022\u2026\u2028-\u202e\u2030\u2039\u203a\u2044\u20ac\u20b9\u2122\u2212\u2215\u2219-\u221a\u221e\u2248\u2260\u2264\u2265]*$/;
/** Whether every text in a value can be drawn with them. */
export function brandFontsCover(value: unknown): boolean {
  if (typeof value === "string") return value.startsWith("signature:") || BRAND_SIGNS.test(pdfText(value));
  if (Array.isArray(value)) return value.every(brandFontsCover);
  return !value || typeof value !== "object" || Object.values(value).every(brandFontsCover);
}
