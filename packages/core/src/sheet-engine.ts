import { UserFacingError } from "./errors";
import {
  cellText,
  cleanTabName,
  cleanWorkbook,
  findTab,
  parseA1,
  rangeA1,
  SHEET_LIMITS,
  sheetId,
  usedRange,
  type CellValue,
  type SheetRange,
  type SheetTab,
  type Workbook,
} from "./sheet-format";

/**
 * Server-side spreadsheet changes (the MCP's tools) run on a headless Univer workbook, the same engine the editor uses, so
 * formulas are recalculated and styles stored exactly as the editor would. Univer is imported only when a change runs, so
 * pages that only list sheets don't load it.
 */

// Univer's facade types are mixins added by side-effect imports, so the facade is typed loosely here.
type Facade = { api: any; wb: any };

let loading: Promise<(data: Workbook) => { facade: Facade; dispose: () => void }> | null = null;

async function loadEngine() {
  const [core, formula, sheets, sheetsFormula, numfmt, sort, facade, sheetsEn, formulaEn, numfmtEn] = await Promise.all([
    import("@univerjs/core"),
    import("@univerjs/engine-formula"),
    import("@univerjs/sheets"),
    import("@univerjs/sheets-formula"),
    import("@univerjs/sheets-numfmt"),
    import("@univerjs/sheets-sort"),
    import("@univerjs/core/facade"),
    import("@univerjs/sheets/locale/en-US"),
    import("@univerjs/sheets-formula/locale/en-US"),
    import("@univerjs/sheets-numfmt/locale/en-US"),
    import("@univerjs/sheets/facade"),
    import("@univerjs/engine-formula/facade"),
    import("@univerjs/sheets-formula/facade"),
    import("@univerjs/sheets-numfmt/facade"),
    import("@univerjs/sheets-sort/facade"),
  ]);
  const { Univer, LocaleType, UniverInstanceType, mergeLocales, LogLevel } = core;
  const locales = { [LocaleType.EN_US]: mergeLocales(sheetsEn.default, formulaEn.default, numfmtEn.default) };
  return (data: Workbook) => {
    const univer = new Univer({ locale: LocaleType.EN_US, locales, logLevel: LogLevel.ERROR });
    univer.registerPlugin(formula.UniverFormulaEnginePlugin);
    univer.registerPlugin(sheets.UniverSheetsPlugin);
    univer.registerPlugin(sheetsFormula.UniverSheetsFormulaPlugin);
    univer.registerPlugin(numfmt.UniverSheetsNumfmtPlugin);
    univer.registerPlugin(sort.UniverSheetsSortPlugin);
    univer.createUnit(UniverInstanceType.UNIVER_SHEET, structuredClone(data));
    const api = facade.FUniver.newAPI(univer) as any;
    return { facade: { api, wb: api.getActiveWorkbook() }, dispose: () => univer.dispose() };
  };
}

async function recalculate(api: any) {
  const f = api.getFormula();
  const done = f.onCalculationResultApplied(10_000);
  f.executeCalculation();
  try {
    await done;
  } catch {
    // A formula that takes over 10 seconds keeps its last value; the editor recalculates it when the sheet opens.
  }
}

/** Opens the workbook headless, runs `fn`, recalculates and returns the cleaned result. */
export async function withWorkbook<T>(data: Workbook, fn: (f: Facade) => T | Promise<T>): Promise<{ result: T; data: Workbook }> {
  loading ??= loadEngine();
  const open = await loading;
  const { facade, dispose } = open(data);
  try {
    const result = await fn(facade);
    await recalculate(facade.api);
    return { result, data: cleanWorkbook(facade.wb.save()) };
  } finally {
    dispose();
  }
}

function tabFacade(wb: any, tab: SheetTab): any {
  const sh = wb.getSheetBySheetId(tab.id);
  if (!sh) throw new UserFacingError(`There's no tab called "${tab.name}".`);
  return sh;
}

function rangeFacade(sh: any, r: SheetRange): any {
  return sh.getRange(r.startRow, r.startColumn, r.endRow - r.startRow + 1, r.endColumn - r.startColumn + 1);
}

function locate(data: Workbook, a1: string, tabName?: string | null) {
  const probe = parseA1(a1);
  const tab = findTab(data, probe.tab ?? tabName ?? null);
  const { range } = parseA1(a1, { rows: tab.rowCount, columns: tab.columnCount });
  return { tab, range };
}

/** Grows a tab so the range fits (sheets start at 1000 × 26). */
function ensureSize(sh: any, tab: SheetTab, r: SheetRange) {
  if (r.endRow >= SHEET_LIMITS.rows || r.endColumn >= SHEET_LIMITS.columns)
    throw new UserFacingError(`A tab can have up to ${SHEET_LIMITS.rows.toLocaleString("en-IN")} rows and ${SHEET_LIMITS.columns} columns.`);
  if (r.endRow >= tab.rowCount) sh.setRowCount(r.endRow + 1);
  if (r.endColumn >= tab.columnCount) sh.setColumnCount(r.endColumn + 1);
}

// ── Reading ───────────────────────────────────────────────────────────────────────────────────────────────────────

export type RangeRead = {
  tab: string;
  range: string;
  /** Values as stored (numbers stay numbers; formulas show their last result). */
  values: CellValue[][];
  /** What the cell shows, with its number format applied. */
  display: string[][];
  /** The formula of each cell ("" when it has none). */
  formulas: string[][];
};

/** Reads a range; with no range, the tab's used range (capped at 5,000 cells unless `maxCells` says otherwise). */
export async function readSheetRange(data: Workbook, opts: { tab?: string | null; range?: string | null; maxCells?: number }): Promise<RangeRead> {
  const tab = opts.range ? locate(data, opts.range, opts.tab).tab : findTab(data, opts.tab ?? null);
  const range = opts.range ? locate(data, opts.range, opts.tab).range : usedRange(tab);
  if (!range) return { tab: tab.name, range: "", values: [], display: [], formulas: [] };
  const maxCells = opts.maxCells ?? 5000;
  const cols = range.endColumn - range.startColumn + 1;
  const rows = Math.max(1, Math.min(range.endRow - range.startRow + 1, Math.floor(maxCells / cols)));
  if (cols > maxCells) throw new UserFacingError(`Read up to ${maxCells.toLocaleString("en-IN")} cells at a time.`);
  const capped = { ...range, endRow: Math.min(range.endRow, range.startRow + rows - 1, tab.rowCount - 1), endColumn: Math.min(range.endColumn, tab.columnCount - 1) };
  const { result } = await withWorkbook(data, ({ wb }) => {
    const r = rangeFacade(tabFacade(wb, tab), capped);
    return { values: r.getValues() as CellValue[][], display: r.getDisplayValues() as string[][], formulas: r.getFormulas() as string[][] };
  });
  return { tab: tab.name, range: rangeA1(capped), ...result, values: result.values.map((row) => row.map((v) => v ?? null)) };
}

// ── Writing ───────────────────────────────────────────────────────────────────────────────────────────────────────

export type CellInput = string | number | boolean | null;

function toCell(v: CellInput): Record<string, unknown> {
  if (v === null || v === "") return { v: null };
  if (typeof v === "string") {
    if (v.startsWith("=") && v.length > 1) {
      if (v.length > SHEET_LIMITS.formulaChars) throw new UserFacingError("That formula is too long.");
      return { f: v };
    }
    if (/^-?\d+(\.\d+)?$/.test(v.trim()) && v.trim().length < 16) return { v: Number(v.trim()) };
    return { v: v.slice(0, SHEET_LIMITS.stringChars) };
  }
  if (typeof v === "number" && !Number.isFinite(v)) return { v: null };
  return { v };
}

function checkGrid(values: CellInput[][]) {
  if (!Array.isArray(values) || !values.length || !values.every(Array.isArray)) throw new UserFacingError("Give the values as rows, each a list of cells.");
  const cells = values.reduce((n, row) => n + row.length, 0);
  if (cells > 50_000) throw new UserFacingError("Write up to 50,000 cells at a time.");
}

/** Writes values starting at the top-left cell of `range`. Strings starting with "=" are formulas. */
export async function writeSheetRange(data: Workbook, opts: { tab?: string | null; range: string; values: CellInput[][] }) {
  checkGrid(opts.values);
  const { tab, range: start } = locate(data, opts.range, opts.tab);
  const width = Math.max(...opts.values.map((r) => r.length));
  const range = { startRow: start.startRow, startColumn: start.startColumn, endRow: start.startRow + opts.values.length - 1, endColumn: start.startColumn + width - 1 };
  const grid = opts.values.map((row) => Array.from({ length: width }, (_, i) => toCell(row[i] ?? null)));
  const out = await withWorkbook(data, ({ wb }) => {
    const sh = tabFacade(wb, tab);
    ensureSize(sh, tab, range);
    rangeFacade(sh, range).setValues(grid);
  });
  return { data: out.data, tab: tab.name, range: rangeA1(range), cells: grid.length * width };
}

/** Adds rows after the last row with anything in it (from column A, or the column `range` starts at). */
export async function appendSheetRows(data: Workbook, opts: { tab?: string | null; values: CellInput[][]; column?: string | null }) {
  checkGrid(opts.values);
  const tab = findTab(data, opts.tab ?? null);
  const used = usedRange(tab);
  const col = opts.column ? parseA1(`${opts.column.replace(/\d+/g, "")}1`).range.startColumn : 0;
  const a1 = `${rangeA1({ startRow: used ? used.endRow + 1 : 0, endRow: used ? used.endRow + 1 : 0, startColumn: col, endColumn: col })}`;
  return writeSheetRange(data, { tab: tab.name, range: a1, values: opts.values });
}

export async function clearSheetRange(data: Workbook, opts: { tab?: string | null; range: string; what?: "contents" | "formats" | "all" }) {
  const { tab, range } = locate(data, opts.range, opts.tab);
  const what = opts.what ?? "contents";
  const out = await withWorkbook(data, ({ wb }) => {
    const r = rangeFacade(tabFacade(wb, tab), range);
    if (what === "contents") r.clear({ contentsOnly: true });
    else if (what === "formats") r.clear({ formatOnly: true });
    else r.clear();
  });
  return { data: out.data, tab: tab.name, range: rangeA1(range) };
}

// ── Formatting ────────────────────────────────────────────────────────────────────────────────────────────────────

export const SHEET_NUMBER_FORMATS: Record<string, string> = {
  plain: "General",
  number: "#,##0.00",
  integer: "#,##0",
  currency: "₹#,##0.00",
  currency_usd: "$#,##0.00",
  percent: "0.00%",
  date: "dd/mm/yyyy",
  datetime: "dd/mm/yyyy hh:mm",
  time: "hh:mm",
  text: "@",
};

export type CellFormat = {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strikethrough?: boolean;
  fontSize?: number;
  fontFamily?: string;
  fontColor?: string | null;
  background?: string | null;
  /** A preset (plain, number, integer, currency, currency_usd, percent, date, datetime, time, text) or a pattern like "#,##0.0". */
  numberFormat?: string;
  horizontalAlign?: "left" | "center" | "right";
  verticalAlign?: "top" | "middle" | "bottom";
  wrap?: boolean;
  borders?: {
    sides?: "all" | "outside" | "inside" | "top" | "bottom" | "left" | "right" | "horizontal" | "vertical" | "none";
    style?: "thin" | "medium" | "thick" | "dashed" | "dotted" | "double";
    color?: string;
  };
};

const COLOR = /^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/;
const BORDER_STYLES = { thin: 1, dotted: 3, dashed: 4, double: 7, medium: 8, thick: 13 } as const;

function checkColor(c: string | null | undefined, what: string) {
  if (c && !COLOR.test(c)) throw new UserFacingError(`${what} must be a hex colour like #1d4ed8.`);
}

export async function formatSheetRange(data: Workbook, opts: { tab?: string | null; range: string; format: CellFormat }) {
  const { tab, range } = locate(data, opts.range, opts.tab);
  const f = opts.format ?? {};
  checkColor(f.fontColor, "The text colour");
  checkColor(f.background, "The fill colour");
  checkColor(f.borders?.color, "The border colour");
  if (f.fontSize !== undefined && (!Number.isFinite(f.fontSize) || f.fontSize < 6 || f.fontSize > 96)) throw new UserFacingError("Font size must be between 6 and 96.");
  const pattern = f.numberFormat === undefined ? undefined : SHEET_NUMBER_FORMATS[f.numberFormat] ?? f.numberFormat;
  if (pattern !== undefined && (pattern.length > 100 || /[<>]/.test(pattern))) throw new UserFacingError("That number format isn't valid.");
  const out = await withWorkbook(data, ({ wb }) => {
    const r = rangeFacade(tabFacade(wb, tab), range);
    if (f.bold !== undefined) r.setFontWeight(f.bold ? "bold" : "normal");
    if (f.italic !== undefined) r.setFontStyle(f.italic ? "italic" : "normal");
    if (f.underline !== undefined || f.strikethrough !== undefined) r.setFontLine(f.strikethrough ? "line-through" : f.underline ? "underline" : "none");
    if (f.fontSize !== undefined) r.setFontSize(Math.round(f.fontSize));
    if (f.fontFamily !== undefined) r.setFontFamily(f.fontFamily.replace(/[^\w ,-]/g, "").slice(0, 60) || null);
    if (f.fontColor !== undefined) r.setFontColor(f.fontColor);
    if (f.background !== undefined) {
      if (f.background) r.setBackgroundColor(f.background);
      else r.setBackground(null);
    }
    if (pattern !== undefined) r.setNumberFormat(pattern);
    if (f.horizontalAlign) r.setHorizontalAlignment(f.horizontalAlign === "right" ? "normal" : f.horizontalAlign); // Univer calls right "normal"
    if (f.verticalAlign) r.setVerticalAlignment(f.verticalAlign);
    if (f.wrap !== undefined) r.setWrap(f.wrap);
    if (f.borders) {
      const sides = f.borders.sides ?? "all";
      r.setBorder(sides, sides === "none" ? 0 : BORDER_STYLES[f.borders.style ?? "thin"], f.borders.color ?? "#000000");
    }
  });
  return { data: out.data, tab: tab.name, range: rangeA1(range) };
}

// ── Layout ────────────────────────────────────────────────────────────────────────────────────────────────────────

export type SheetLayout = {
  frozenRows?: number;
  frozenColumns?: number;
  /** Column letter → width in pixels, e.g. { "A": 180 }. */
  columnWidths?: Record<string, number>;
  /** Row number (from 1) → height in pixels. */
  rowHeights?: Record<string, number>;
  merge?: string[];
  unmerge?: string[];
  hiddenColumns?: string[];
  shownColumns?: string[];
  hiddenRows?: number[];
  shownRows?: number[];
  gridlines?: boolean;
  tabColor?: string | null;
};

export async function setSheetLayout(data: Workbook, opts: { tab?: string | null; layout: SheetLayout }) {
  const tab = findTab(data, opts.tab ?? null);
  const l = opts.layout ?? {};
  checkColor(l.tabColor, "The tab colour");
  const col = (letter: string) => parseA1(`${letter.replace(/[^A-Za-z]/g, "")}1`).range.startColumn;
  const out = await withWorkbook(data, ({ wb }) => {
    const sh = tabFacade(wb, tab);
    if (l.frozenRows !== undefined || l.frozenColumns !== undefined) {
      const rows = Math.max(0, Math.min(50, Math.round(l.frozenRows ?? tab.freeze?.ySplit ?? 0)));
      const cols = Math.max(0, Math.min(20, Math.round(l.frozenColumns ?? tab.freeze?.xSplit ?? 0)));
      if (!rows && !cols) sh.cancelFreeze();
      else sh.setFrozenRows(rows), sh.setFrozenColumns(cols);
    }
    for (const [letter, w] of Object.entries(l.columnWidths ?? {})) sh.setColumnWidth(col(letter), Math.max(10, Math.min(2000, Math.round(w))));
    for (const [row, h] of Object.entries(l.rowHeights ?? {})) {
      const r = Number(row) - 1;
      if (!Number.isInteger(r) || r < 0 || r >= tab.rowCount) throw new UserFacingError(`Row ${row} isn't in the tab.`);
      sh.setRowHeight(r, Math.max(10, Math.min(1000, Math.round(h))));
    }
    for (const a1 of l.unmerge ?? []) rangeFacade(sh, locate(data, a1, tab.name).range).breakApart();
    for (const a1 of l.merge ?? []) {
      const r = locate(data, a1, tab.name).range;
      if (r.startRow === r.endRow && r.startColumn === r.endColumn) throw new UserFacingError(`Merge needs more than one cell (${a1}).`);
      rangeFacade(sh, r).merge();
    }
    for (const c of l.hiddenColumns ?? []) sh.hideColumns(col(c), 1);
    for (const c of l.shownColumns ?? []) sh.showColumns(col(c), 1);
    for (const r of l.hiddenRows ?? []) sh.hideRows(r - 1, 1);
    for (const r of l.shownRows ?? []) sh.showRows(r - 1, 1);
    if (l.gridlines !== undefined) sh.setHiddenGridlines(!l.gridlines);
    if (l.tabColor !== undefined) sh.setTabColor(l.tabColor ?? "");
  });
  return { data: out.data, tab: tab.name };
}

export async function sortSheetRange(
  data: Workbook,
  opts: { tab?: string | null; range?: string | null; by: { column: string; ascending?: boolean }[]; hasHeader?: boolean },
) {
  const tab = opts.range ? locate(data, opts.range, opts.tab).tab : findTab(data, opts.tab ?? null);
  const full = opts.range ? locate(data, opts.range, opts.tab).range : usedRange(tab);
  if (!full) throw new UserFacingError("That tab is empty.");
  const range = opts.hasHeader ? { ...full, startRow: full.startRow + 1 } : full;
  if (range.endRow <= range.startRow) return { data, tab: tab.name, range: rangeA1(full) };
  if (!opts.by?.length) throw new UserFacingError("Say which column to sort by.");
  const spec = opts.by.map((b) => {
    const c = parseA1(`${b.column.replace(/[^A-Za-z]/g, "")}1`).range.startColumn;
    if (c < range.startColumn || c > range.endColumn) throw new UserFacingError(`Column ${b.column} isn't in the range.`);
    return { column: c, ascending: b.ascending !== false };
  });
  const out = await withWorkbook(data, ({ wb }) => {
    rangeFacade(tabFacade(wb, tab), range).sort(spec);
  });
  return { data: out.data, tab: tab.name, range: rangeA1(range) };
}

/** Finds text in cell values (and, with `inFormulas`, in formulas) and replaces it. Returns how many cells changed. */
export async function findReplaceInSheet(
  data: Workbook,
  opts: { find: string; replace: string; tab?: string | null; matchCase?: boolean; wholeCell?: boolean; inFormulas?: boolean },
) {
  if (!opts.find) throw new UserFacingError("Say what to find.");
  const tabs = opts.tab ? [findTab(data, opts.tab)] : data.sheetOrder.map((id) => data.sheets[id]!);
  const flags = opts.matchCase ? "g" : "gi";
  const escaped = opts.find.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(opts.wholeCell ? `^${escaped}$` : escaped, flags);
  const changes: { tab: SheetTab; row: number; col: number; cell: Record<string, unknown> }[] = [];
  for (const tab of tabs) {
    for (const [rk, row] of Object.entries(tab.cellData)) {
      for (const [ck, cell] of Object.entries(row)) {
        if (cell.f) {
          if (!opts.inFormulas) continue;
          re.lastIndex = 0;
          if (re.test(cell.f)) changes.push({ tab, row: +rk, col: +ck, cell: { f: cell.f.replace(re, opts.replace) } });
          continue;
        }
        if (typeof cell.v !== "string" && typeof cell.v !== "number") continue;
        const text = typeof cell.v === "number" ? String(cell.v) : cellText(cell);
        re.lastIndex = 0;
        if (!re.test(text)) continue;
        const next = text.replace(re, () => opts.replace);
        changes.push({ tab, row: +rk, col: +ck, cell: toCell(typeof cell.v === "number" ? next : next.startsWith("=") ? `'${next}` : next) });
      }
    }
  }
  if (!changes.length) return { data, cells: 0 };
  const out = await withWorkbook(data, ({ wb }) => {
    for (const c of changes) tabFacade(wb, c.tab).getRange(c.row, c.col).setValue(c.cell);
  });
  return { data: out.data, cells: changes.length };
}

// ── Tabs (no engine needed) ───────────────────────────────────────────────────────────────────────────────────────

export function addSheetTab(data: Workbook, opts: { name?: string | null; index?: number | null; rows?: number; columns?: number }) {
  if (data.sheetOrder.length >= SHEET_LIMITS.tabs) throw new UserFacingError(`A spreadsheet can have up to ${SHEET_LIMITS.tabs} tabs.`);
  const taken = new Set(Object.values(data.sheets).map((t) => t.name.toLowerCase()));
  let n = data.sheetOrder.length + 1;
  let name = cleanTabName(opts.name, "");
  if (name && taken.has(name.toLowerCase())) throw new UserFacingError(`There's already a tab called "${name}".`);
  while (!name || taken.has(name.toLowerCase())) name = `Sheet${n++}`;
  const id = sheetId();
  const tab: SheetTab = { id, name, rowCount: Math.min(opts.rows ?? 1000, SHEET_LIMITS.rows), columnCount: Math.min(opts.columns ?? 26, SHEET_LIMITS.columns), mergeData: [], cellData: {} };
  const order = [...data.sheetOrder];
  const at = opts.index == null ? order.length : Math.max(0, Math.min(order.length, Math.round(opts.index)));
  order.splice(at, 0, id);
  return { data: cleanWorkbook({ ...data, sheetOrder: order, sheets: { ...data.sheets, [id]: tab } }), tab: name };
}

export function renameSheetTab(data: Workbook, opts: { tab: string; name: string }) {
  const tab = findTab(data, opts.tab);
  const name = cleanTabName(opts.name, "");
  if (!name) throw new UserFacingError("Give the tab a name.");
  if (Object.values(data.sheets).some((t) => t.id !== tab.id && t.name.toLowerCase() === name.toLowerCase()))
    throw new UserFacingError(`There's already a tab called "${name}".`);
  return { data: cleanWorkbook({ ...data, sheets: { ...data.sheets, [tab.id]: { ...tab, name } } }), tab: name };
}

export function deleteSheetTab(data: Workbook, opts: { tab: string }) {
  const tab = findTab(data, opts.tab);
  if (data.sheetOrder.length <= 1) throw new UserFacingError("A spreadsheet needs at least one tab.");
  const sheets = { ...data.sheets };
  delete sheets[tab.id];
  return { data: cleanWorkbook({ ...data, sheetOrder: data.sheetOrder.filter((id) => id !== tab.id), sheets }), tab: tab.name };
}

export function moveSheetTab(data: Workbook, opts: { tab: string; index: number }) {
  const tab = findTab(data, opts.tab);
  const order = data.sheetOrder.filter((id) => id !== tab.id);
  order.splice(Math.max(0, Math.min(order.length, Math.round(opts.index))), 0, tab.id);
  return { data: cleanWorkbook({ ...data, sheetOrder: order }), tab: tab.name };
}
