import { docBlocks, pdfCheckbox, pdfRuns, type Block } from "./doc-export";
import { textMarkdownToHtml } from "./doc-format";
import type { DocumentPalette } from "./document-look";

/**
 * A document's text (Markdown or plain; docs/DOCUMENTS.md "Formatting") for its PDF. The web page shows the same HTML
 * (textMarkdownToHtml), styled in apps/web/src/components/billing-doc/document-view.module.css.
 */

type Content = Record<string, unknown>;

const HEADING = [0, 15, 13, 11.5, 10.5] as const;
const RULE = "#d9dce1";

const textLength = (blocks: Block[]): number =>
  blocks.reduce((n, b) => n + (b.t === "p" ? b.runs.reduce((a, r) => a + r.text.length, 0) : b.t === "code" ? b.text.length : b.t === "quote" ? textLength(b.blocks) : b.t === "list" ? b.items.reduce((a, i) => a + textLength(i.blocks), 0) : 0), 0);

/** `top`: not inside a list, table or callout, where a heading may start a new page (see keepHeadings). */
function toPdf(blocks: Block[], c: DocumentPalette, width: number, top: boolean): Content[] {
  const out: Content[] = [];
  blocks.forEach((b, n) => {
    const last = n === blocks.length - 1;
    const after = (space: number) => (last && !top ? 0 : space);
    if (b.t === "p" && b.level) {
      const text: Content = { text: pdfRuns(b.runs), bold: true, fontSize: HEADING[b.level], color: b.level <= 2 ? c.ink : undefined, alignment: b.align, margin: [0, n ? 8 : 0, 0, b.level <= 2 ? 3 : 4], ...(top ? { headlineLevel: 1 } : {}) };
      out.push(text);
      if (b.level <= 2 && top) out.push({ canvas: [{ type: "line", x1: 0, y1: 0, x2: width, y2: 0, lineWidth: 0.75, lineColor: c.line }], margin: [0, 0, 0, 7] });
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
      const items = b.items.map((i) => ({ stack: toPdf(i.blocks, c, width - 20, false), margin: [0, 0, 0, 2.5] }));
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

export function documentTextPdf(text: string, palette: DocumentPalette, width = 515): Content[] {
  return toPdf(docBlocks(textMarkdownToHtml(text)), palette, width, true);
}

/** A4's height without the bottom margin, less room for a heading and the first lines or table row under it. */
const LAST_HEADING_TOP = 842 - 48 - 85;
/** pdfmake's pageBreakBefore: a heading at the very bottom of a page moves to the next one, with what it's about. */
export const keepHeadings = (node: { headlineLevel?: number; startPosition: { top: number } }) => Boolean(node.headlineLevel) && node.startPosition.top > LAST_HEADING_TOP;

const GLYPHS: [RegExp, string][] = [
  [/[\u2713\u2714\u2705\u2611]\ufe0f?/g, "\u221a"],
  [/[\u2717\u2718\u274c\u274e]\ufe0f?/g, "\u00d7"],
  [/[\u25aa\u25e6\u2023\u25b8\u25ba\u27a4\u2b50\u2605]\ufe0f?/g, "\u2022"],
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
