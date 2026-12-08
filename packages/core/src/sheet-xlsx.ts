import ExcelJS from "exceljs";
import JSZip from "jszip";
import { UserFacingError } from "./errors";
import { downloadPublicFile } from "./media-import";
import { readSheetRange, withWorkbook } from "./sheet-engine";
import {
  cellText,
  cleanTabName,
  cleanWorkbook,
  columnLetters,
  findTab,
  newWorkbook,
  parseA1,
  SHEET_LIMITS,
  sheetId,
  usedRange,
  type SheetCell,
  type SheetTab,
  type Workbook,
} from "./sheet-format";

/**
 * Spreadsheet files in and out (docs/SHEETS.md "Import and export"): Excel (.xlsx) through ExcelJS (MIT) and CSV with a
 * small parser of our own. Imports keep values, formulas (with their last results), number formats, fonts, fills,
 * borders, alignment, wrap, merged cells, column widths, row heights, hidden rows and columns, frozen panes, tab colours
 * and links; charts, images, pivot tables, conditional formatting and data validation don't come in (a warning says so).
 * Exports write the same things back out. CSV is one tab, as the cells show (number formats applied).
 */

export const SHEET_FILE_MAX_BYTES = 10 * 1024 * 1024;
export const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
/** A zip that unpacks to more than this isn't a spreadsheet someone made (zip bombs). */
const UNPACKED_MAX = 150 * 1024 * 1024;
const SAFE_URL = /^(https?:\/\/|mailto:)/i;
/** Excel's day 0 (dates are days since 30 Dec 1899, in UTC). */
const EXCEL_EPOCH = Date.UTC(1899, 11, 30);
const DAY_MS = 86_400_000;

export type ImportedSheet = { data: Workbook; warnings: string[]; source: "xlsx" | "csv"; title: string | null };

// ── Telling files apart ───────────────────────────────────────────────────────────────────────────────────────────

/** Excel (.xlsx), CSV / TSV text, or a file we can't import (old .xls, anything binary). */
export function sheetFileKind(data: Buffer, name = ""): "xlsx" | "csv" {
  if (data.length > SHEET_FILE_MAX_BYTES) throw new UserFacingError("Spreadsheet files can be up to 10 MB.");
  if (data.length >= 4 && data.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0])))
    throw new UserFacingError("That's an old Excel file (.xls). Open it in Excel or Google Sheets and save it as .xlsx, then import that.");
  if (data.length >= 4 && data.readUInt32LE(0) === 0x04034b50) return "xlsx";
  if (/\.(xlsx|xlsm|xls|ods|numbers)$/i.test(name)) throw new UserFacingError("That file isn't an Excel file (.xlsx) we can read.");
  // Text: no NUL bytes in the first 8 KB, and it decodes as UTF-8.
  if (data.subarray(0, 8192).includes(0)) throw new UserFacingError("That file isn't a spreadsheet (.xlsx or .csv).");
  return "csv";
}

/** The sheet's title from the file's name ("Prices 2026.xlsx" → "Prices 2026"). */
export function sheetTitleFromFileName(name: string | null | undefined): string | null {
  const t = (name ?? "").replace(/[\u0000-\u001f]/g, "").replace(/\.(xlsx|xlsm|csv|tsv|txt)$/i, "").trim();
  return t ? t.slice(0, 200) : null;
}

/** A Google Sheets link's Excel export (the sheet must be shared as "Anyone with the link"), or null. */
export function googleSheetExportUrl(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return null;
  }
  if (url.hostname !== "docs.google.com") return null;
  const id = /^\/spreadsheets\/(?:u\/\d+\/)?d\/([\w-]{20,})/.exec(url.pathname)?.[1];
  return id ? `https://docs.google.com/spreadsheets/d/${id}/export?format=xlsx` : null;
}

/**
 * A spreadsheet file from a link: a Google Sheets link (its Excel export), a Google Drive or Dropbox share link to an
 * .xlsx or .csv file, or a direct public link. Links are checked like any outside download (public https only,
 * redirects checked again).
 */
export async function downloadSheetFile(link: string, download: typeof downloadPublicFile = downloadPublicFile): Promise<{ data: Buffer; name: string; google: boolean }> {
  const google = googleSheetExportUrl(link);
  const got = await download(google ?? link);
  if (got.data.length > SHEET_FILE_MAX_BYTES) throw new UserFacingError("Spreadsheet files can be up to 10 MB.");
  const name = /\.(xlsx|csv|tsv)$/i.test(got.name) ? got.name : `${sheetTitleFromFileName(got.name) ?? (google ? "Google Sheet" : "Spreadsheet")}${google ? ".xlsx" : ""}`;
  return { data: got.data, name, google: !!google };
}

/** Imports an .xlsx or .csv file as a workbook (formulas without a stored result are calculated). */
export async function importSheetFile(data: Buffer, name = ""): Promise<ImportedSheet> {
  const kind = sheetFileKind(data, name);
  const title = sheetTitleFromFileName(name);
  if (kind === "xlsx") return { ...(await xlsxToWorkbook(data)), source: "xlsx", title };
  const text = new TextDecoder("utf-8").decode(data);
  const tabName = title ?? "Sheet1";
  return { data: await calculateMissing(csvToWorkbook(text, { tabName })), warnings: [], source: "csv", title };
}

/** Formulas that came in without a value (CSV, or Excel files saved by tools that don't store results) are calculated. */
async function calculateMissing(wb: Workbook): Promise<Workbook> {
  const needs = Object.values(wb.sheets).some((t) => Object.values(t.cellData).some((row) => Object.values(row).some((c) => c.f && (c.v === undefined || c.v === null))));
  if (!needs) return wb;
  return (await withWorkbook(wb, () => undefined)).data;
}

// ── CSV ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Splits CSV / TSV text into rows (RFC 4180 quotes, CRLF or LF, a leading BOM; the delimiter is guessed). */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, "");
  const firstLine = src.slice(0, src.search(/\r?\n|$/));
  const counts = { ",": 0, ";": 0, "\t": 0 } as Record<string, number>;
  let quoted = false;
  for (const ch of firstLine) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && ch in counts) counts[ch]!++;
  }
  const delim = counts["\t"]! > counts[","]! && counts["\t"]! >= counts[";"]! ? "\t" : counts[";"]! > counts[","]! ? ";" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let i = 0;
  let inQuotes = false;
  while (i < src.length) {
    const ch = src[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (src[i + 1] === '"') (field += '"'), (i += 2);
        else (inQuotes = false), i++;
      } else (field += ch), i++;
      continue;
    }
    if (ch === '"' && field === "") (inQuotes = true), i++;
    else if (ch === delim) row.push(field), (field = ""), i++;
    else if (ch === "\r" || ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      i += ch === "\r" && src[i + 1] === "\n" ? 2 : 1;
    } else (field += ch), i++;
    if (rows.length > SHEET_LIMITS.rows) throw new UserFacingError(`A tab can have up to ${SHEET_LIMITS.rows.toLocaleString("en-IN")} rows.`);
  }
  if (field !== "" || row.length) row.push(field), rows.push(row);
  return rows;
}

const NUMBER = /^-?(0|[1-9]\d{0,14})(\.\d+)?([eE][-+]?\d{1,3})?$/;

/** A CSV field as a cell: numbers (not ones with leading zeros, like PIN codes), TRUE / FALSE, formulas, or text. */
function csvCell(text: string): SheetCell | null {
  if (text === "") return null;
  const t = text.trim();
  if (NUMBER.test(t)) return { v: Number(t), t: 2 };
  if (/^(true|false)$/i.test(t)) return { v: t.toUpperCase() === "TRUE", t: 3 };
  if (t.startsWith("=") && t.length > 1 && t.length <= SHEET_LIMITS.formulaChars) return { f: t };
  return { v: text.slice(0, SHEET_LIMITS.stringChars), t: 1 };
}

/** CSV text as a one-tab workbook. */
export function csvToWorkbook(text: string, opts: { tabName?: string } = {}): Workbook {
  const rows = parseCsv(text);
  const cols = rows.reduce((m, r) => Math.max(m, r.length), 0);
  if (cols > SHEET_LIMITS.columns) throw new UserFacingError(`A tab can have up to ${SHEET_LIMITS.columns} columns.`);
  const wb = newWorkbook([cleanTabName(opts.tabName, "Sheet1").slice(0, 100)], { rows: Math.max(1000, rows.length + 100), columns: Math.max(26, cols) });
  const tab = wb.sheets[wb.sheetOrder[0]!]!;
  let cells = 0;
  rows.forEach((r, ri) =>
    r.forEach((field, ci) => {
      const c = csvCell(field);
      if (!c) return;
      if (++cells > SHEET_LIMITS.cells) throw new UserFacingError(`A spreadsheet can hold up to ${SHEET_LIMITS.cells.toLocaleString("en-IN")} cells.`);
      (tab.cellData[ri] ??= {})[ci] = c;
    }),
  );
  return cleanWorkbook(wb);
}

/** A field for CSV: quoted when needed. Text that a spreadsheet would run as a formula gets a leading ' (CSV injection). */
function csvField(display: string, raw: unknown): string {
  let s = display;
  if (typeof raw === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** One tab as CSV (what the cells show, with number formats applied). */
export async function workbookToCsv(wb: Workbook, opts: { tab?: string | null } = {}): Promise<{ csv: string; tab: string }> {
  const tab = findTab(wb, opts.tab ?? null);
  const used = usedRange(tab);
  if (!used) return { csv: "", tab: tab.name };
  const read = await readSheetRange(wb, { tab: tab.name, range: `A1:${columnLetters(used.endColumn)}${used.endRow + 1}`, maxCells: SHEET_LIMITS.cells });
  const lines = read.display.map((row, r) => row.map((d, c) => csvField(d ?? "", read.values[r]?.[c])).join(","));
  return { csv: lines.join("\r\n") + "\r\n", tab: tab.name };
}

// ── Excel → workbook ──────────────────────────────────────────────────────────────────────────────────────────────

const BORDER_IN: Record<string, number> = {
  thin: 1,
  hair: 2,
  dotted: 3,
  dashed: 4,
  dashDot: 5,
  dashDotDot: 6,
  double: 7,
  medium: 8,
  mediumDashed: 9,
  mediumDashDot: 10,
  mediumDashDotDot: 11,
  slantDashDot: 12,
  thick: 13,
};
const BORDER_OUT = Object.fromEntries(Object.entries(BORDER_IN).map(([k, v]) => [v, k])) as Record<number, ExcelJS.BorderStyle>;
const H_IN: Record<string, number> = { left: 1, center: 2, centerContinuous: 2, right: 3, justify: 4, distributed: 6, fill: 1 };
const H_OUT: Record<number, ExcelJS.Alignment["horizontal"]> = { 1: "left", 2: "center", 3: "right", 4: "justify", 5: "justify", 6: "distributed" };
const V_IN: Record<string, number> = { top: 1, middle: 2, bottom: 3, justify: 2, distributed: 2 };
const V_OUT: Record<number, ExcelJS.Alignment["vertical"]> = { 1: "top", 2: "middle", 3: "bottom" };

/** "FF1D4ED8" → "#1d4ed8" (theme and indexed colours aren't resolved; they're left out). */
function argbToHex(c: Partial<ExcelJS.Color> | undefined): string | undefined {
  const argb = c?.argb;
  if (typeof argb !== "string" || !/^[0-9a-fA-F]{6,8}$/.test(argb)) return undefined;
  return `#${argb.slice(-6).toLowerCase()}`;
}
const hexToArgb = (hex: unknown): string | undefined => {
  if (typeof hex !== "string") return undefined;
  const m = /^#([0-9a-f]{6}|[0-9a-f]{3})(?:[0-9a-f]{2})?$/i.exec(hex.trim());
  if (!m) {
    const rgb = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/i.exec(hex.trim());
    return rgb ? `FF${[rgb[1], rgb[2], rgb[3]].map((n) => Math.min(255, Number(n)).toString(16).padStart(2, "0")).join("").toUpperCase()}` : undefined;
  }
  const h = m[1]!.length === 3 ? [...m[1]!].map((x) => x + x).join("") : m[1]!;
  return `FF${h.toUpperCase()}`;
};

/** An Excel cell's style as a Univer style (only what differs from the defaults). */
function styleIn(s: Partial<ExcelJS.Style>): Record<string, unknown> | null {
  const out: Record<string, unknown> = {};
  const f = s.font;
  if (f) {
    if (f.bold) out.bl = 1;
    if (f.italic) out.it = 1;
    if (f.underline) out.ul = { s: 1 };
    if (f.strike) out.st = { s: 1 };
    if (typeof f.size === "number" && f.size !== 11 && f.size > 0 && f.size < 200) out.fs = f.size;
    if (typeof f.name === "string" && f.name && f.name !== "Calibri") out.ff = f.name.slice(0, 100);
    const cl = argbToHex(f.color);
    if (cl && cl !== "#000000") out.cl = { rgb: cl };
  }
  const fill = s.fill;
  if (fill && fill.type === "pattern" && fill.pattern === "solid") {
    const bg = argbToHex(fill.fgColor);
    if (bg) out.bg = { rgb: bg };
  }
  const b = s.border;
  if (b) {
    const bd: Record<string, unknown> = {};
    for (const [side, key] of [["top", "t"], ["bottom", "b"], ["left", "l"], ["right", "r"]] as const) {
      const e = b[side];
      const st = e?.style ? BORDER_IN[e.style] : undefined;
      if (st) bd[key] = { s: st, cl: { rgb: argbToHex(e!.color) ?? "#000000" } };
    }
    if (Object.keys(bd).length) out.bd = bd;
  }
  const a = s.alignment;
  if (a) {
    const ht = a.horizontal ? H_IN[a.horizontal] : undefined;
    if (ht) out.ht = ht;
    const vt = a.vertical ? V_IN[a.vertical] : undefined;
    if (vt) out.vt = vt;
    if (a.wrapText) out.tb = 3;
    if (typeof a.textRotation === "number" && a.textRotation) out.tr = { a: a.textRotation > 90 ? 90 - a.textRotation : a.textRotation, v: 0 };
  }
  if (typeof s.numFmt === "string" && s.numFmt && s.numFmt !== "General") out.n = { pattern: s.numFmt.slice(0, 200) };
  return Object.keys(out).length ? out : null;
}

/** A cell with a link: rich text whose one range is the link (how the editor stores links). */
function linkCell(text: string, url: string): SheetCell {
  const shown = (text || url).replace(/[\r\n]+/g, " ").slice(0, 2000);
  return {
    p: {
      id: sheetId(),
      documentStyle: {},
      body: {
        dataStream: `${shown}\r\n`,
        paragraphs: [{ startIndex: shown.length }],
        customRanges: [{ startIndex: 0, endIndex: shown.length - 1, rangeId: sheetId(), rangeType: 0, properties: { url } }],
      },
    },
    t: 1,
  };
}

const richTextString = (v: unknown): string =>
  typeof v === "object" && v !== null && Array.isArray((v as ExcelJS.CellRichTextValue).richText)
    ? (v as ExcelJS.CellRichTextValue).richText.map((r) => r.text).join("")
    : typeof v === "string"
      ? v
      : v === null || v === undefined
        ? ""
        : String(v);

/** An Excel value (or a formula's result) as a stored value. */
function valueIn(v: unknown): { v?: string | number | boolean; t?: number; date?: boolean } {
  if (v === null || v === undefined) return {};
  if (typeof v === "number") return Number.isFinite(v) ? { v, t: 2 } : {};
  if (typeof v === "boolean") return { v, t: 3 };
  if (typeof v === "string") return { v: v.slice(0, SHEET_LIMITS.stringChars), t: 1 };
  if (v instanceof Date) return Number.isFinite(v.getTime()) ? { v: Math.round(((v.getTime() - EXCEL_EPOCH) / DAY_MS) * 1e8) / 1e8, t: 2, date: true } : {};
  if (typeof v === "object" && "error" in v) return { v: String((v as ExcelJS.CellErrorValue).error), t: 1 };
  if (typeof v === "object" && "richText" in v) return { v: richTextString(v).slice(0, SHEET_LIMITS.stringChars), t: 1 };
  return {};
}

/** Checks the file is an Excel workbook and not a disguised zip bomb. */
async function checkXlsx(data: Buffer) {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(data);
  } catch {
    throw new UserFacingError("That Excel file couldn't be read. Is it damaged?");
  }
  if (!zip.file("xl/workbook.xml")) throw new UserFacingError("That file isn't an Excel workbook (.xlsx).");
  let unpacked = 0;
  zip.forEach((_, f) => (unpacked += (f as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0));
  if (unpacked > UNPACKED_MAX) throw new UserFacingError("That Excel file is too big to import.");
}

/** An .xlsx file as a workbook, with notes about anything that didn't come in. */
export async function xlsxToWorkbook(data: Buffer): Promise<{ data: Workbook; warnings: string[] }> {
  if (data.length > SHEET_FILE_MAX_BYTES) throw new UserFacingError("Spreadsheet files can be up to 10 MB.");
  await checkXlsx(data);
  const book = new ExcelJS.Workbook();
  try {
    await book.xlsx.load(data as unknown as ArrayBuffer, { ignoreNodes: ["dataValidations", "conditionalFormatting", "extLst"] } as never);
  } catch {
    throw new UserFacingError("That Excel file couldn't be read. Is it damaged, or protected with a password?");
  }
  const warnings = new Set<string>();
  const styleIds = new Map<string, string>();
  const styles: Workbook["styles"] = {};
  const sheets: Record<string, SheetTab> = {};
  const order: string[] = [];
  const names = new Set<string>();
  let cells = 0;
  const styleId = (st: Record<string, unknown>) => {
    const key = JSON.stringify(st);
    let id = styleIds.get(key);
    if (!id) {
      id = sheetId(6);
      styleIds.set(key, id);
      styles[id] = st;
    }
    return id;
  };

  for (const ws of book.worksheets) {
    if (order.length >= SHEET_LIMITS.tabs) {
      warnings.add(`Only the first ${SHEET_LIMITS.tabs} tabs were imported.`);
      break;
    }
    const wsAny = ws as unknown as { state?: string; properties: { tabColor?: Partial<ExcelJS.Color>; defaultColWidth?: number; defaultRowHeight?: number }; getImages?: () => unknown[]; model: { merges?: string[] } };
    if (ws.rowCount > SHEET_LIMITS.rows || ws.columnCount > SHEET_LIMITS.columns)
      throw new UserFacingError(`"${ws.name}" is too big: a tab can have up to ${SHEET_LIMITS.rows.toLocaleString("en-IN")} rows and ${SHEET_LIMITS.columns} columns.`);
    if (wsAny.getImages?.().length) warnings.add("Images and charts aren't imported.");
    let name = cleanTabName(ws.name, `Sheet${order.length + 1}`);
    for (let n = 2; names.has(name.toLowerCase()); n++) name = `${cleanTabName(ws.name, "Sheet")} (${n})`;
    names.add(name.toLowerCase());
    const id = sheetId();
    const cellData: SheetTab["cellData"] = {};
    const rowData: NonNullable<SheetTab["rowData"]> = {};
    ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      const r = rowNumber - 1;
      if (typeof row.height === "number" && row.height > 0) (rowData[r] ??= {}).h = Math.round((row.height * 4) / 3);
      if (row.hidden) (rowData[r] ??= {}).hd = 1;
      row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
        if (cell.type === ExcelJS.ValueType.Merge) return;
        const c = colNumber - 1;
        let out: SheetCell = {};
        let isDate = false;
        const v = cell.value;
        if (cell.type === ExcelJS.ValueType.Formula) {
          const formula = cell.formula;
          if (formula && formula.length < SHEET_LIMITS.formulaChars) out.f = `=${formula}`;
          const res = valueIn(cell.result);
          if (res.v !== undefined) (out.v = res.v), (out.t = res.t);
          isDate = !!res.date;
        } else if (cell.type === ExcelJS.ValueType.Hyperlink) {
          const h = v as ExcelJS.CellHyperlinkValue;
          const text = richTextString(h.text);
          const url = typeof h.hyperlink === "string" ? h.hyperlink.trim() : "";
          if (url && SAFE_URL.test(url)) out = linkCell(text, url);
          else if (text) out = { v: text.slice(0, SHEET_LIMITS.stringChars), t: 1 };
        } else {
          const res = valueIn(v);
          if (res.v !== undefined) (out.v = res.v), (out.t = res.t);
          isDate = !!res.date;
        }
        const st = styleIn(cell.style ?? {});
        const withDate = isDate && !(st && st.n) ? { ...(st ?? {}), n: { pattern: "dd/mm/yyyy" } } : st;
        if (withDate) out.s = styleId(withDate);
        if (!Object.keys(out).length) return;
        if (++cells > SHEET_LIMITS.cells) throw new UserFacingError(`A spreadsheet can hold up to ${SHEET_LIMITS.cells.toLocaleString("en-IN")} cells.`);
        (cellData[r] ??= {})[c] = out;
      });
    });
    const columnData: NonNullable<SheetTab["columnData"]> = {};
    for (let c = 1; c <= Math.min(Math.max(ws.columnCount, ws.columns?.length ?? 0), SHEET_LIMITS.columns); c++) {
      const col = ws.getColumn(c);
      if (typeof col.width === "number" && col.width > 0) (columnData[c - 1] ??= {}).w = Math.round(col.width * 7 + 5);
      if (col.hidden) (columnData[c - 1] ??= {}).hd = 1;
    }
    const mergeData = (wsAny.model.merges ?? [])
      .map((m) => {
        try {
          return parseA1(m, { rows: SHEET_LIMITS.rows, columns: SHEET_LIMITS.columns }).range;
        } catch {
          return null;
        }
      })
      .filter((m): m is NonNullable<typeof m> => !!m);
    const view = ws.views?.[0] as Partial<ExcelJS.WorksheetViewFrozen> | undefined;
    const xSplit = view?.state === "frozen" ? Math.max(0, Math.round(view.xSplit ?? 0)) : 0;
    const ySplit = view?.state === "frozen" ? Math.max(0, Math.round(view.ySplit ?? 0)) : 0;
    const maxRow = Math.max(-1, ...Object.keys(cellData).map(Number), ...mergeData.map((m) => m.endRow));
    const maxCol = Math.max(-1, ...Object.values(cellData).flatMap((r) => Object.keys(r).map(Number)), ...mergeData.map((m) => m.endColumn));
    const defW = wsAny.properties.defaultColWidth;
    const defH = wsAny.properties.defaultRowHeight;
    sheets[id] = {
      id,
      name,
      tabColor: argbToHex(wsAny.properties.tabColor),
      hidden: wsAny.state === "hidden" || wsAny.state === "veryHidden" ? 1 : undefined,
      rowCount: Math.min(SHEET_LIMITS.rows, Math.max(1000, maxRow + 101)),
      columnCount: Math.min(SHEET_LIMITS.columns, Math.max(26, maxCol + 1)),
      freeze: xSplit || ySplit ? { xSplit, ySplit, startRow: ySplit || -1, startColumn: xSplit || -1 } : undefined,
      defaultColumnWidth: typeof defW === "number" && defW > 0 ? Math.round(defW * 7 + 5) : undefined,
      defaultRowHeight: typeof defH === "number" && defH > 0 && defH !== 15 ? Math.round((defH * 4) / 3) : undefined,
      mergeData,
      cellData,
      rowData,
      columnData,
    };
    order.push(id);
  }
  if (!order.length) throw new UserFacingError("That Excel file has no tabs.");
  if (order.every((id) => sheets[id]!.hidden)) sheets[order[0]!]!.hidden = undefined;
  const wb = cleanWorkbook({ id: sheetId(), name: "", appVersion: "1.6.2", locale: "enUS", styles, sheetOrder: order, sheets });
  return { data: await calculateMissing(wb), warnings: [...warnings] };
}

// ── Workbook → Excel ──────────────────────────────────────────────────────────────────────────────────────────────

/** A Univer style as an Excel style. */
function styleOut(s: Record<string, unknown>): Partial<ExcelJS.Style> {
  const out: Partial<ExcelJS.Style> = {};
  const font: Partial<ExcelJS.Font> = {};
  if (s.bl === 1) font.bold = true;
  if (s.it === 1) font.italic = true;
  if ((s.ul as { s?: number } | undefined)?.s === 1) font.underline = true;
  if ((s.st as { s?: number } | undefined)?.s === 1) font.strike = true;
  if (typeof s.fs === "number") font.size = s.fs;
  if (typeof s.ff === "string") font.name = s.ff;
  const cl = hexToArgb((s.cl as { rgb?: string } | undefined)?.rgb);
  if (cl) font.color = { argb: cl };
  if (Object.keys(font).length) out.font = font;
  const bg = hexToArgb((s.bg as { rgb?: string } | undefined)?.rgb);
  if (bg) out.fill = { type: "pattern", pattern: "solid", fgColor: { argb: bg } };
  const bd = s.bd as Record<string, { s?: number; cl?: { rgb?: string } }> | undefined;
  if (bd && typeof bd === "object") {
    const border: Partial<ExcelJS.Borders> = {};
    for (const [key, side] of [["t", "top"], ["b", "bottom"], ["l", "left"], ["r", "right"]] as const) {
      const e = bd[key];
      const style = e?.s ? BORDER_OUT[e.s] : undefined;
      if (style) border[side] = { style, color: { argb: hexToArgb(e!.cl?.rgb) ?? "FF000000" } };
    }
    if (Object.keys(border).length) out.border = border;
  }
  const align: Partial<ExcelJS.Alignment> = {};
  if (typeof s.ht === "number" && H_OUT[s.ht]) align.horizontal = H_OUT[s.ht];
  if (typeof s.vt === "number" && V_OUT[s.vt]) align.vertical = V_OUT[s.vt];
  if (s.tb === 3) align.wrapText = true;
  const tr = s.tr as { a?: number } | undefined;
  if (tr && typeof tr.a === "number" && tr.a) align.textRotation = tr.a < 0 ? 90 - tr.a : Math.min(90, tr.a);
  if (Object.keys(align).length) out.alignment = align;
  const n = (s.n as { pattern?: string } | undefined)?.pattern;
  if (typeof n === "string" && n) out.numFmt = n;
  return out;
}

/** Excel's tab-name rules: 31 characters, none of []:*?/\ and unique. */
function excelTabName(name: string, used: Set<string>): string {
  const base = name.replace(/[[\]:*?/\\]/g, " ").replace(/^'+|'+$/g, "").trim().slice(0, 31) || "Sheet";
  let out = base;
  for (let n = 2; used.has(out.toLowerCase()); n++) out = `${base.slice(0, 31 - String(n).length - 3)} (${n})`;
  used.add(out.toLowerCase());
  return out;
}

/** The link and text of a rich-text cell (its first link), if it has one. */
function cellLink(c: SheetCell): { text: string; url: string } | null {
  const body = c.p && typeof c.p === "object" ? (c.p as { body?: { customRanges?: { rangeType?: number; properties?: { url?: unknown } }[] } }).body : null;
  const link = body?.customRanges?.find((r) => r.rangeType === 0 && typeof r.properties?.url === "string" && SAFE_URL.test(r.properties.url as string));
  return link ? { text: cellText(c), url: link.properties!.url as string } : null;
}

/** The workbook as an .xlsx file. */
export async function workbookToXlsx(data: Workbook, opts: { title?: string | null } = {}): Promise<Buffer> {
  const wb = cleanWorkbook(data);
  const book = new ExcelJS.Workbook();
  book.creator = "ASR";
  if (opts.title) book.title = opts.title.slice(0, 200);
  const used = new Set<string>();
  const styleCache = new Map<string, Partial<ExcelJS.Style>>();
  for (const id of wb.sheetOrder) {
    const tab = wb.sheets[id]!;
    const fz = tab.freeze && (tab.freeze.xSplit > 0 || tab.freeze.ySplit > 0) ? tab.freeze : null;
    const ws = book.addWorksheet(excelTabName(tab.name, used), {
      state: tab.hidden ? "hidden" : "visible",
      properties: { tabColor: tab.tabColor ? { argb: hexToArgb(tab.tabColor) } : undefined } as never,
      views: fz ? [{ state: "frozen", xSplit: fz.xSplit, ySplit: fz.ySplit, showGridLines: tab.showGridlines !== 0 }] : [{ showGridLines: tab.showGridlines !== 0 }],
    });
    if (tab.defaultColumnWidth && tab.defaultColumnWidth !== 88) ws.properties.defaultColWidth = Math.max(1, (tab.defaultColumnWidth - 5) / 7);
    if (tab.defaultRowHeight && tab.defaultRowHeight !== 24) ws.properties.defaultRowHeight = (tab.defaultRowHeight * 3) / 4;
    for (const [k, col] of Object.entries(tab.columnData ?? {})) {
      const c = ws.getColumn(Number(k) + 1);
      if (col.w) c.width = Math.max(0.5, Math.round(((col.w - 5) / 7) * 100) / 100);
      if (col.hd) c.hidden = true;
    }
    for (const [k, row] of Object.entries(tab.rowData ?? {})) {
      const r = ws.getRow(Number(k) + 1);
      if (row.h) r.height = Math.round(row.h * 0.75 * 100) / 100;
      if (row.hd) r.hidden = true;
    }
    for (const [rk, row] of Object.entries(tab.cellData)) {
      for (const [ck, c] of Object.entries(row)) {
        const cell = ws.getCell(Number(rk) + 1, Number(ck) + 1);
        const link = c.p ? cellLink(c) : null;
        if (c.f) cell.value = { formula: c.f.slice(1), result: (c.v ?? undefined) as never } as ExcelJS.CellFormulaValue;
        else if (link) cell.value = { text: link.text, hyperlink: link.url };
        else if (c.v !== undefined && c.v !== null) cell.value = c.v;
        else if (c.p) cell.value = cellText(c);
        const st = typeof c.s === "string" ? wb.styles[c.s] : c.s && typeof c.s === "object" ? c.s : undefined;
        if (st) {
          const key = typeof c.s === "string" ? c.s : JSON.stringify(st);
          let x = styleCache.get(key);
          if (!x) styleCache.set(key, (x = styleOut(st)));
          if (Object.keys(x).length) cell.style = x;
        }
      }
    }
    for (const m of tab.mergeData) ws.mergeCells(m.startRow + 1, m.startColumn + 1, m.endRow + 1, m.endColumn + 1);
  }
  return Buffer.from(await book.xlsx.writeBuffer());
}

/** A safe file name for a download ("Prices 2026" → "Prices 2026.xlsx"). */
export function sheetFileName(title: string, ext: "xlsx" | "csv", tab?: string): string {
  const base = (title || "Spreadsheet").replace(/[\u0000-\u001f\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120) || "Spreadsheet";
  const t = tab ? ` - ${tab.replace(/[\u0000-\u001f\\/:*?"<>|]+/g, " ").trim().slice(0, 60)}` : "";
  return `${base}${t}.${ext}`;
}
