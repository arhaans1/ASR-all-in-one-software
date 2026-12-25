/// <reference path="./pdfmake.d.ts" />
import {
  AlignmentType,
  BorderStyle,
  Document,
  ExternalHyperlink,
  HeadingLevel,
  ImageRun,
  LevelFormat,
  Packer,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
  type ParagraphChild,
} from "docx";
import { parseDocument } from "htmlparser2";
import sharp from "sharp";
import { decodeEntities, sanitizeDocHtml } from "./doc-format";
import { downloadPublicFile } from "./media-import";

/**
 * Exporting a doc as a Word file or a PDF (docs/DOCS.md "Import and export"). The doc's HTML (the editor's fixed set
 * of tags, @asr/core doc-format) is read into blocks and runs once, then written out by each format. Images are
 * embedded: images inside the doc as they are, images from links downloaded like any outside file (public https
 * only, at most 30, each re-encoded and at most 1600 px wide); one that can't be fetched becomes its link.
 */

export type DocExportFormat = "docx" | "pdf";
export const DOC_EXPORT_TYPES: Record<DocExportFormat, string> = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pdf: "application/pdf",
};

export type Run = { text: string; bold?: boolean; italic?: boolean; underline?: boolean; strike?: boolean; code?: boolean; mark?: boolean; sub?: boolean; sup?: boolean; link?: string; br?: boolean };
type Align = "left" | "center" | "right" | "justify";
type Item = { checked?: boolean; blocks: Block[] };
export type Block =
  | { t: "p"; level: 0 | 1 | 2 | 3 | 4; runs: Run[]; align?: Align }
  | { t: "quote"; blocks: Block[] }
  | { t: "code"; text: string }
  | { t: "hr" }
  | { t: "image"; src: string; alt: string }
  | { t: "list"; kind: "bullet" | "number" | "task"; start: number; items: Item[] }
  | { t: "table"; rows: { header: boolean; cells: { colspan: number; blocks: Block[] }[] }[] };

/** A piece of a pdfmake document (see pdfmake's docs). */
type Content = Record<string, unknown>;

type Node = { type: string; name?: string; data?: string; attribs?: Record<string, string>; children?: Node[] };

// ── HTML → blocks ───────────────────────────────────────────────────────────────

const MARKS: Record<string, keyof Run> = { strong: "bold", em: "italic", u: "underline", s: "strike", code: "code", mark: "mark", sub: "sub", sup: "sup" };

function runsOf(nodes: Node[], style: Omit<Run, "text"> = {}, out: Run[] = [], images: Block[] = []): Run[] {
  for (const n of nodes) {
    if (n.type === "text") {
      const text = decodeEntities(n.data ?? "");
      if (text) out.push({ ...style, text });
    } else if (n.name === "br") out.push({ ...style, text: "", br: true });
    else if (n.name === "img") images.push({ t: "image", src: n.attribs?.src ?? "", alt: n.attribs?.alt ?? "" });
    else if (n.name === "a") runsOf(n.children ?? [], { ...style, link: n.attribs?.href }, out, images);
    else if (n.name && MARKS[n.name]) runsOf(n.children ?? [], { ...style, [MARKS[n.name]!]: true }, out, images);
    else runsOf(n.children ?? [], style, out, images);
  }
  return out;
}

const alignOf = (n: Node): Align | undefined => /text-align:\s*(left|center|right|justify)/.exec(n.attribs?.style ?? "")?.[1] as Align | undefined;
const textOf = (n: Node): string => (n.type === "text" ? decodeEntities(n.data ?? "") : (n.children ?? []).map(textOf).join(""));

function blocksOf(nodes: Node[]): Block[] {
  const out: Block[] = [];
  let loose: Node[] = [];
  const flush = () => {
    if (loose.some((n) => n.type !== "text" || (n.data ?? "").trim())) paragraph(loose);
    loose = [];
  };
  const paragraph = (children: Node[], level: 0 | 1 | 2 | 3 | 4 = 0, align?: Align) => {
    const images: Block[] = [];
    const runs = runsOf(children, {}, [], images);
    if (runs.length || !images.length) out.push({ t: "p", level, runs, align });
    out.push(...images);
  };
  for (const n of nodes) {
    if (n.type !== "tag") {
      if (n.type === "text") loose.push(n);
      continue;
    }
    const name = n.name!;
    if (MARKS[name] || name === "a" || name === "br" || name === "span") {
      loose.push(n);
      continue;
    }
    flush();
    const kids = n.children ?? [];
    if (name === "p") paragraph(kids, 0, alignOf(n));
    else if (/^h[1-4]$/.test(name)) paragraph(kids, Number(name[1]) as 1 | 2 | 3 | 4, alignOf(n));
    else if (name === "blockquote") out.push({ t: "quote", blocks: blocksOf(kids) });
    else if (name === "pre") out.push({ t: "code", text: textOf(n).replace(/\n$/, "") });
    else if (name === "hr") out.push({ t: "hr" });
    else if (name === "img") out.push({ t: "image", src: n.attribs?.src ?? "", alt: n.attribs?.alt ?? "" });
    else if (name === "ul" || name === "ol") {
      const kind = name === "ol" ? "number" : n.attribs?.["data-type"] === "taskList" ? "task" : "bullet";
      const items = kids.filter((k) => k.name === "li").map((li) => ({ checked: kind === "task" ? li.attribs?.["data-checked"] === "true" : undefined, blocks: blocksOf(li.children ?? []) }));
      out.push({ t: "list", kind, start: Math.max(1, Number(n.attribs?.start) || 1), items });
    } else if (name === "table") {
      const rows: Extract<Block, { t: "table" }>["rows"] = [];
      const walk = (ns: Node[]) => {
        for (const k of ns) {
          if (k.name === "tr") {
            const cells = (k.children ?? []).filter((c) => c.name === "td" || c.name === "th");
            if (cells.length) rows.push({ header: cells.every((c) => c.name === "th"), cells: cells.map((c) => ({ colspan: Math.max(1, Number(c.attribs?.colspan) || 1), blocks: blocksOf(c.children ?? []) })) });
          } else if (k.children) walk(k.children);
        }
      };
      walk(kids);
      if (rows.length) out.push({ t: "table", rows });
    } else out.push(...blocksOf(kids));
  }
  flush();
  return out;
}

/** The doc's content as blocks (exported for tests). */
export function docBlocks(html: string): Block[] {
  return blocksOf(parseDocument(sanitizeDocHtml(html)).children as unknown as Node[]);
}

// ── Images ──────────────────────────────────────────────────────────────────────

type Img = { data: Buffer; type: "png" | "jpg"; width: number; height: number };
const IMAGES_MAX = 30;

async function loadImages(blocks: Block[], download: typeof downloadPublicFile): Promise<Map<string, Img | null>> {
  const srcs = new Set<string>();
  const walk = (bs: Block[]) => {
    for (const b of bs) {
      if (b.t === "image" && b.src) srcs.add(b.src);
      else if (b.t === "quote") walk(b.blocks);
      else if (b.t === "list") b.items.forEach((i) => walk(i.blocks));
      else if (b.t === "table") b.rows.forEach((r) => r.cells.forEach((c) => walk(c.blocks)));
    }
  };
  walk(blocks);
  const out = new Map<string, Img | null>();
  for (const src of [...srcs]) {
    if (out.size >= IMAGES_MAX) {
      out.set(src, null);
      continue;
    }
    try {
      const raw = src.startsWith("data:") ? Buffer.from(src.slice(src.indexOf(",") + 1), "base64") : /^https:\/\//i.test(src) ? (await download(src)).data : null;
      if (!raw || raw.length > 15 * 1024 * 1024) throw new Error("skip");
      const img = sharp(raw, { limitInputPixels: 50_000_000 }).rotate().resize({ width: 1600, withoutEnlargement: true });
      const jpeg = (await sharp(raw).metadata()).format === "jpeg";
      const { data, info } = await (jpeg ? img.jpeg({ quality: 85 }) : img.png()).toBuffer({ resolveWithObject: true });
      out.set(src, { data, type: jpeg ? "jpg" : "png", width: info.width, height: info.height });
    } catch {
      out.set(src, null);
    }
  }
  return out;
}

const fit = (img: Img, max: number) => (img.width > max ? { width: max, height: Math.round((img.height * max) / img.width) } : { width: img.width, height: img.height });

// ── Word ────────────────────────────────────────────────────────────────────────

const HEADINGS = [undefined, HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4] as const;
const ALIGN = { left: AlignmentType.LEFT, center: AlignmentType.CENTER, right: AlignmentType.RIGHT, justify: AlignmentType.JUSTIFIED } as const;

function docxRuns(runs: Run[]): ParagraphChild[] {
  const text = (r: Run) =>
    new TextRun({
      text: r.text,
      break: r.br ? 1 : undefined,
      bold: r.bold,
      italics: r.italic,
      underline: r.underline || r.link ? {} : undefined,
      strike: r.strike,
      highlight: r.mark ? "yellow" : undefined,
      subScript: r.sub,
      superScript: r.sup,
      font: r.code ? "Consolas" : undefined,
      color: r.link ? "1155CC" : undefined,
    });
  return runs.map((r) => (r.link && /^(https?:|mailto:|tel:)/i.test(r.link) ? new ExternalHyperlink({ link: r.link, children: [text(r)] }) : text(r)));
}

type DocxCtx = { indent: number; lists: { n: number }; quote?: boolean };

function docxBlocks(blocks: Block[], images: Map<string, Img | null>, ctx: DocxCtx, maxWidth = 600): (Paragraph | Table)[] {
  const out: (Paragraph | Table)[] = [];
  const indent = ctx.indent && !ctx.quote ? { left: ctx.indent * 360 } : undefined;
  for (const b of blocks) {
    if (b.t === "p") out.push(new Paragraph({ heading: HEADINGS[b.level], style: ctx.quote && !b.level ? "Quote" : undefined, alignment: b.align ? ALIGN[b.align] : undefined, indent, children: docxRuns(b.runs) }));
    else if (b.t === "quote") {
      for (const p of docxBlocks(b.blocks, images, { ...ctx, indent: ctx.indent + 1, quote: true }, maxWidth)) out.push(p);
    } else if (b.t === "code") {
      out.push(new Paragraph({ indent, shading: { type: ShadingType.CLEAR, fill: "F3F4F6", color: "auto" }, children: b.text.split("\n").map((line, i) => new TextRun({ text: line, font: "Consolas", break: i ? 1 : undefined })) }));
    } else if (b.t === "hr") out.push(new Paragraph({ border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: "CCCCCC", space: 1 } }, children: [] }));
    else if (b.t === "image") {
      const img = images.get(b.src);
      out.push(
        new Paragraph({
          indent,
          children: img ? [new ImageRun({ type: img.type, data: img.data, transformation: fit(img, maxWidth), altText: b.alt ? { name: b.alt, description: b.alt, title: b.alt } : undefined })] : docxRuns([{ text: b.alt || b.src.slice(0, 200), link: b.src.startsWith("data:") ? undefined : b.src }]),
        }),
      );
    } else if (b.t === "list") {
      // Each numbered list counts from its own start (a numbering instance of its own).
      const instance = ++ctx.lists.n;
      const reference = b.kind === "number" ? (b.start > 1 ? `numbers-${b.start}` : "numbers") : "bullets";
      b.items.forEach((item) => {
        item.blocks.forEach((child, k) => {
          if (k === 0 && child.t === "p") {
            const runs = b.kind === "task" ? [{ text: item.checked ? "☑ " : "☐ " }, ...child.runs] : child.runs;
            out.push(
              new Paragraph({
                children: docxRuns(runs),
                ...(b.kind === "task" ? { indent: { left: (ctx.indent + 1) * 360 } } : { numbering: { reference, level: Math.min(ctx.indent, 8), instance: b.kind === "number" ? instance : undefined } }),
              }),
            );
          } else out.push(...docxBlocks([child], images, { ...ctx, indent: ctx.indent + 1 }, maxWidth));
        });
      });
    } else if (b.t === "table") {
      const columns = Math.max(...b.rows.map((r) => r.cells.reduce((n, c) => n + c.colspan, 0)));
      out.push(
        new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          rows: b.rows.map(
            (r) =>
              new TableRow({
                tableHeader: r.header || undefined,
                children: r.cells.map((c) => {
                  const inner = docxBlocks(c.blocks, images, { ...ctx, indent: 0, quote: false }, Math.floor(maxWidth / columns));
                  return new TableCell({ columnSpan: c.colspan > 1 ? c.colspan : undefined, shading: r.header ? { type: ShadingType.CLEAR, fill: "F3F4F6", color: "auto" } : undefined, children: inner.length ? inner : [new Paragraph({})] });
                }),
              }),
          ),
        }),
      );
      out.push(new Paragraph({}));
    }
  }
  return out;
}

const levels = (format: (typeof LevelFormat)[keyof typeof LevelFormat], text: (l: number) => string, start = 1) =>
  Array.from({ length: 9 }, (_, level) => ({ level, format, text: text(level), start: level ? 1 : start, alignment: AlignmentType.LEFT, style: { paragraph: { indent: { left: 720 + level * 360, hanging: 360 } } } }));

/** The starts of numbered lists that don't count from 1. */
function listStarts(blocks: Block[], out = new Set<number>()): Set<number> {
  for (const b of blocks) {
    if (b.t === "list") {
      if (b.kind === "number" && b.start > 1) out.add(b.start);
      b.items.forEach((i) => listStarts(i.blocks, out));
    } else if (b.t === "quote") listStarts(b.blocks, out);
    else if (b.t === "table") b.rows.forEach((r) => r.cells.forEach((c) => listStarts(c.blocks, out)));
  }
  return out;
}

/** The doc as a Word file. */
export async function docToDocx(title: string, html: string, deps: { download?: typeof downloadPublicFile } = {}): Promise<Buffer> {
  const blocks = docBlocks(html);
  const images = await loadImages(blocks, deps.download ?? downloadPublicFile);
  const doc = new Document({
    title,
    creator: "ASR",
    styles: {
      default: { document: { run: { font: "Arial", size: 22 } } },
      paragraphStyles: [{ id: "Quote", name: "Quote", basedOn: "Normal", next: "Normal", run: { italics: true, color: "555555" }, paragraph: { indent: { left: 720 } } }],
    },
    numbering: {
      config: [
        { reference: "bullets", levels: levels(LevelFormat.BULLET, (l) => ["•", "◦", "▪"][l % 3]!) },
        { reference: "numbers", levels: levels(LevelFormat.DECIMAL, (l) => `%${l + 1}.`) },
        ...[...listStarts(blocks)].map((start) => ({ reference: `numbers-${start}`, levels: levels(LevelFormat.DECIMAL, (l) => `%${l + 1}.`, start) })),
      ],
    },
    sections: [{ children: docxBlocks(blocks, images, { indent: 0, lists: { n: 0 } }) }],
  });
  return Packer.toBuffer(doc);
}

// ── PDF ─────────────────────────────────────────────────────────────────────────

/**
 * pdfmake 0.2 (its pdfkit fork is CommonJS throughout; pdfmake 0.3's pdfkit require()s ESM-only packages, which the
 * Vercel runtime refuses). Loaded on the first PDF only, never when @asr/core is imported: loading it at start took
 * down every route that uses @asr/core when the server couldn't load it (7 Dec 2026). Fonts are
 * pdfmake's embedded Roboto (nothing is read from disk: the built-in PDF fonts would read .afm files), and images are
 * data: URLs embedded before (pdfmake reads any other image string as a file path).
 */
let printer: Promise<import("pdfmake").Printer> | null = null;
function pdf() {
  printer ??= (async () => {
    const [{ default: PdfPrinter }, { default: vfs }] = await Promise.all([import("pdfmake"), import("pdfmake/build/vfs_fonts.js")]);
    const font = (name: string) => Buffer.from(vfs[name]!, "base64");
    return new PdfPrinter({
      Roboto: { normal: font("Roboto-Regular.ttf"), bold: font("Roboto-Medium.ttf"), italics: font("Roboto-Italic.ttf"), bolditalics: font("Roboto-MediumItalic.ttf") },
    });
  })().catch((error: unknown) => {
    printer = null;
    throw error;
  });
  return printer;
}

let brandPrinter: ReturnType<typeof pdf> | null = null;
/** With the editorial documents' fonts too (Poppins, Fira Sans: document-fonts.generated.ts), loaded when first needed. */
function brandPdf() {
  brandPrinter ??= (async () => {
    const [{ default: PdfPrinter }, { DOCUMENT_FONTS }] = await Promise.all([import("pdfmake"), import("./document-fonts.generated")]);
    const font = (name: string) => Buffer.from(DOCUMENT_FONTS[name]!, "base64");
    const same = (name: string) => ({ normal: font(name), bold: font(name), italics: font(name), bolditalics: font(name) });
    return new PdfPrinter({
      Poppins: { ...same("Poppins-Regular"), bold: font("Poppins-Bold"), bolditalics: font("Poppins-Bold") },
      PoppinsMedium: same("Poppins-Medium"),
      Fira: { normal: font("FiraSans-Regular"), bold: font("FiraSans-SemiBold"), italics: font("FiraSans-Italic"), bolditalics: font("FiraSans-SemiBoldItalic") },
    });
  })().catch((error: unknown) => {
    brandPrinter = null;
    throw error;
  });
  return brandPrinter;
}

const printerFor = (def: Record<string, unknown>) => ((def.defaultStyle as { font?: string } | undefined)?.font === "Fira" ? brandPdf() : pdf());

/** How tall pieces of a pdfmake document come out at their widths, laid out on one endless page that's thrown away. */
export async function measurePdf(pieces: { content: Record<string, unknown>; width: number }[], defaultStyle: Record<string, unknown>): Promise<number[]> {
  const tops = new Map<string, number>();
  const mark = (id: string) => ({ text: ".", id, fontSize: 1, lineHeight: 1 });
  const def = {
    pageSize: { width: 800, height: 1_000_000 },
    pageMargins: 0,
    defaultStyle,
    content: pieces.flatMap((p, n) => [mark(`a${n}`), { columns: [{ width: p.width, stack: [p.content] }] }, mark(`z${n}`)]),
    pageBreakBefore: (node: { id?: string; startPosition: { top: number } }) => {
      if (node.id) tops.set(node.id, node.startPosition.top);
      return false;
    },
  };
  (await printerFor(def)).createPdfKitDocument(def);
  // The mark's own line comes off (1 pt text).
  const line = (tops.get("z0") ?? 0) && pieces.length ? MARK_LINE : 0;
  return pieces.map((_, n) => Math.max(0, (tops.get(`z${n}`) ?? 0) - (tops.get(`a${n}`) ?? 0) - line));
}
const MARK_LINE = 1.2;

/** Writes a pdfmake document definition as a PDF (images must be data: URLs). Also for documents' PDFs (document-pdf.ts). */
export async function renderPdf(def: Record<string, unknown>): Promise<Buffer> {
  const doc = (await printerFor(def)).createPdfKitDocument(def);
  const chunks: Buffer[] = [];
  return new Promise<Buffer>((resolve, reject) => {
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    doc.end();
  });
}

export const pdfRuns = (runs: Run[]) =>
  runs.map((r) => ({
    text: r.br ? "\n" : r.text,
    bold: r.bold,
    italics: r.italic,
    decoration: r.strike ? ("lineThrough" as const) : r.underline || r.link ? ("underline" as const) : undefined,
    background: r.mark ? "#fff3a3" : r.code ? "#f3f4f6" : undefined,
    sup: r.sup || undefined,
    sub: r.sub || undefined,
    color: r.link ? "#1155cc" : undefined,
    link: r.link && /^(https?:|mailto:|tel:)/i.test(r.link) ? r.link : undefined,
  }));

export const pdfCheckbox = (checked: boolean) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10" viewBox="0 0 10 10"><rect x="0.5" y="0.5" width="9" height="9" rx="1.5" fill="${checked ? "#2563eb" : "white"}" stroke="${checked ? "#2563eb" : "#6b7280"}"/>${checked ? '<path d="M2.5 5.2l1.7 1.7 3.4-3.6" stroke="white" stroke-width="1.4" fill="none"/>' : ""}</svg>`;

function pdfBlocks(blocks: Block[], images: Map<string, Img | null>, maxWidth = 515): Content[] {
  const out: Content[] = [];
  for (const b of blocks) {
    if (b.t === "p") out.push({ text: pdfRuns(b.runs), style: b.level ? `h${b.level}` : "p", alignment: b.align });
    else if (b.t === "quote")
      out.push({ table: { widths: ["*"], body: [[{ stack: pdfBlocks(b.blocks, images, maxWidth - 20), color: "#4b5563" }]] }, layout: { hLineWidth: () => 0, vLineWidth: (i: number) => (i === 0 ? 2 : 0), vLineColor: () => "#d1d5db", paddingLeft: () => 10 }, margin: [0, 2, 0, 8] });
    else if (b.t === "code") out.push({ table: { widths: ["*"], body: [[{ text: b.text, fontSize: 9, preserveLeadingSpaces: true }]] }, layout: { hLineWidth: () => 0, vLineWidth: () => 0, fillColor: () => "#f3f4f6", paddingLeft: () => 8, paddingTop: () => 6, paddingBottom: () => 6 }, margin: [0, 2, 0, 8] });
    else if (b.t === "hr") out.push({ canvas: [{ type: "line", x1: 0, y1: 0, x2: maxWidth, y2: 0, lineWidth: 0.5, lineColor: "#cccccc" }], margin: [0, 6, 0, 10] });
    else if (b.t === "image") {
      const img = images.get(b.src);
      if (img) out.push({ image: `data:image/${img.type === "jpg" ? "jpeg" : "png"};base64,${img.data.toString("base64")}`, ...fit(img, maxWidth), margin: [0, 2, 0, 8] });
      else out.push({ text: pdfRuns([{ text: b.alt || b.src.slice(0, 200), link: b.src.startsWith("data:") ? undefined : b.src }]), style: "p" });
    } else if (b.t === "list") {
      const items = b.items.map((i) => ({ stack: pdfBlocks(i.blocks, images, maxWidth - 20) }));
      if (b.kind === "task") out.push({ stack: b.items.map((i, k) => ({ columns: [{ svg: pdfCheckbox(!!i.checked), width: 10, margin: [0, 2, 6, 0] }, { ...items[k]!, width: "*" }], columnGap: 6 })), margin: [0, 0, 0, 4] });
      else if (b.kind === "number") out.push({ ol: items, start: b.start, margin: [0, 0, 0, 4] });
      else out.push({ ul: items, margin: [0, 0, 0, 4] });
    } else if (b.t === "table") {
      const columns = Math.max(...b.rows.map((r) => r.cells.reduce((n, c) => n + c.colspan, 0)));
      const body = b.rows.map((r) => {
        const row: Content[] = [];
        for (const c of r.cells) {
          row.push({ stack: pdfBlocks(c.blocks, images, Math.floor(maxWidth / columns) - 10), colSpan: c.colspan > 1 ? c.colspan : undefined, fillColor: r.header ? "#f3f4f6" : undefined, bold: r.header || undefined } as Content);
          for (let k = 1; k < c.colspan; k++) row.push({ text: "" });
        }
        while (row.length < columns) row.push({ text: "" });
        return row;
      });
      out.push({ table: { widths: Array.from({ length: columns }, () => "*"), headerRows: b.rows[0]?.header ? 1 : 0, body }, layout: { hLineColor: () => "#d1d5db", vLineColor: () => "#d1d5db", hLineWidth: () => 0.5, vLineWidth: () => 0.5 }, margin: [0, 2, 0, 10] });
    }
  }
  return out;
}

/** The doc as a PDF (A4). Roboto has Latin, Greek, Cyrillic and ₹; text in Indian scripts prints best from the editor. */
export async function docToPdf(title: string, html: string, deps: { download?: typeof downloadPublicFile } = {}): Promise<Buffer> {
  const blocks = docBlocks(html);
  const images = await loadImages(blocks, deps.download ?? downloadPublicFile);
  const def = {
    info: { title, creator: "ASR" },
    pageSize: "A4",
    pageMargins: [40, 48, 40, 48],
    defaultStyle: { font: "Roboto", fontSize: 10.5, lineHeight: 1.3 },
    styles: {
      p: { margin: [0, 0, 0, 6] },
      h1: { fontSize: 22, bold: true, margin: [0, 10, 0, 6] },
      h2: { fontSize: 17, bold: true, margin: [0, 10, 0, 5] },
      h3: { fontSize: 14, bold: true, margin: [0, 8, 0, 4] },
      h4: { fontSize: 12, bold: true, margin: [0, 6, 0, 4] },
    },
    content: pdfBlocks(blocks, images),
  };
  return renderPdf(def);
}

/** A file name for the download: the title without characters file systems refuse. */
export function docExportFileName(title: string, format: DocExportFormat): string {
  const base = title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120) || "Document";
  return `${base}.${format}`;
}
