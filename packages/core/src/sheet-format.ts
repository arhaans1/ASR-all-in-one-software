import { UserFacingError } from "./errors";

/**
 * The stored form of a spreadsheet (docs/SHEETS.md): a Univer workbook snapshot, checked and cleaned before every save.
 * Browser-safe (no Univer import): the editor, the server and the MCP all go through `cleanWorkbook`.
 *
 * Only known keys are kept; values are plain JSON; formulas are strings starting with "="; links inside rich text and
 * the hyperlink plugin are kept only for https, http and mailto; sizes are bounded (`SHEET_LIMITS`).
 */

export const SHEET_LIMITS = {
  tabs: 50,
  rows: 100_000,
  columns: 1_000,
  cells: 1_000_000,
  stringChars: 50_000,
  formulaChars: 8_000,
  styles: 20_000,
  merges: 20_000,
  resourceBytes: 2_000_000,
  totalBytes: 10 * 1024 * 1024,
} as const;

export type CellValue = string | number | boolean | null;
export type SheetCell = { v?: CellValue; f?: string; si?: string; s?: string | Record<string, unknown>; t?: number; p?: Record<string, unknown> };
export type SheetCellData = Record<string, Record<string, SheetCell>>;
export type SheetRange = { startRow: number; endRow: number; startColumn: number; endColumn: number };
export type SheetTab = {
  id: string;
  name: string;
  tabColor?: string;
  hidden?: number;
  rowCount: number;
  columnCount: number;
  zoomRatio?: number;
  freeze?: { xSplit: number; ySplit: number; startRow: number; startColumn: number };
  scrollTop?: number;
  scrollLeft?: number;
  defaultColumnWidth?: number;
  defaultRowHeight?: number;
  mergeData: SheetRange[];
  cellData: SheetCellData;
  rowData?: Record<string, { h?: number; hd?: number; ia?: number; ah?: number }>;
  columnData?: Record<string, { w?: number; hd?: number }>;
  rowHeader?: { width?: number; hidden?: number };
  columnHeader?: { height?: number; hidden?: number };
  showGridlines?: number;
  rightToLeft?: number;
};
export type Workbook = {
  id: string;
  name: string;
  appVersion?: string;
  locale?: string;
  styles: Record<string, Record<string, unknown>>;
  sheetOrder: string[];
  sheets: Record<string, SheetTab>;
  resources?: { name: string; data: string }[];
};

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const COLOR = /^(#[0-9a-fA-F]{3,8}|rgba?\([0-9., ]{5,40}\))$/;
const SAFE_URL = /^(https?:\/\/|mailto:)/i;
const RESOURCE_NAME = /^[A-Z0-9_]{1,80}$/;

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const int = (x: unknown, min: number, max: number): number | undefined =>
  typeof x === "number" && Number.isFinite(x) ? Math.min(max, Math.max(min, Math.round(x))) : undefined;
const num = (x: unknown, min: number, max: number): number | undefined =>
  typeof x === "number" && Number.isFinite(x) ? Math.min(max, Math.max(min, x)) : undefined;
const flag = (x: unknown): number | undefined => (x === 1 || x === true ? 1 : x === 0 || x === false ? 0 : undefined);
const color = (x: unknown): string | undefined => (typeof x === "string" && COLOR.test(x) ? x : undefined);
const tidy = <T extends Record<string, unknown>>(o: T): T => {
  for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k];
  return o;
};

/** A random id like Univer's own (letters and digits). */
export function sheetId(length = 10): string {
  const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return Array.from(bytes, (b) => abc[b % abc.length]).join("");
}

export function cleanSheetTitle(title: string | null | undefined): string {
  const t = (title ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  return t || "Untitled spreadsheet";
}

export function cleanTabName(name: unknown, fallback: string): string {
  const t = typeof name === "string" ? name.replace(/[\u0000-\u001f]/g, "").replace(/[\\/?*[\]:]/g, " ").replace(/\s+/g, " ").trim().slice(0, 100) : "";
  return t || fallback;
}

/** An empty workbook with the given tab names (default one "Sheet1"). */
export function newWorkbook(tabNames: string[] = ["Sheet1"], opts: { rows?: number; columns?: number } = {}): Workbook {
  const names = tabNames.length ? tabNames : ["Sheet1"];
  const sheets: Record<string, SheetTab> = {};
  const order: string[] = [];
  const used = new Set<string>();
  names.slice(0, SHEET_LIMITS.tabs).forEach((n, i) => {
    let name = cleanTabName(n, `Sheet${i + 1}`);
    while (used.has(name.toLowerCase())) name = `${name} (${i + 1})`;
    used.add(name.toLowerCase());
    const id = sheetId();
    order.push(id);
    sheets[id] = { id, name, rowCount: opts.rows ?? 1000, columnCount: opts.columns ?? 26, mergeData: [], cellData: {} };
  });
  return { id: sheetId(), name: "", appVersion: "1.6.2", locale: "enUS", styles: {}, sheetOrder: order, sheets };
}

// ── Cleaning ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** Rich text inside a cell (a small Univer document): kept as is, minus links that aren't https / http / mailto. */
function cleanRichText(p: unknown): Record<string, unknown> | undefined {
  if (!isObj(p)) return undefined;
  const copy = JSON.parse(JSON.stringify(p)) as Record<string, unknown>;
  const body = copy.body;
  if (isObj(body) && Array.isArray(body.customRanges)) {
    body.customRanges = body.customRanges.filter((r) => {
      if (!isObj(r) || !isObj(r.properties)) return true;
      const url = r.properties.url;
      return url === undefined || (typeof url === "string" && SAFE_URL.test(url));
    });
  }
  if (isObj(body) && typeof body.dataStream === "string" && body.dataStream.length > SHEET_LIMITS.stringChars) return undefined;
  return copy;
}

function cleanCell(c: unknown): SheetCell | null {
  if (!isObj(c)) return null;
  const out: SheetCell = {};
  const v = c.v;
  if (typeof v === "string") out.v = v.slice(0, SHEET_LIMITS.stringChars);
  else if (typeof v === "number") out.v = Number.isFinite(v) ? v : null;
  else if (typeof v === "boolean") out.v = v;
  else if (v === null) out.v = null;
  if (typeof c.f === "string" && c.f.startsWith("=") && c.f.length <= SHEET_LIMITS.formulaChars) out.f = c.f;
  if (typeof c.si === "string" && ID.test(c.si)) out.si = c.si;
  if (typeof c.s === "string" && ID.test(c.s)) out.s = c.s;
  else if (isObj(c.s)) out.s = cleanStyle(c.s);
  const t = int(c.t, 1, 4);
  if (t !== undefined) out.t = t;
  const p = cleanRichText(c.p);
  if (p) out.p = p;
  return Object.keys(out).length ? out : null;
}

/** A Univer style (font, fill, borders, alignment, number format): plain JSON values only. */
function cleanStyle(s: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(s)) {
    if (!/^[a-zA-Z]{1,8}$/.test(k)) continue;
    if (typeof v === "string") out[k] = v.slice(0, 500);
    else if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
    else if (typeof v === "boolean") out[k] = v;
    else if (isObj(v) || Array.isArray(v)) {
      const json = JSON.stringify(v);
      if (json.length <= 4000) out[k] = JSON.parse(json);
    }
  }
  return out;
}

function cleanRange(r: unknown, rows: number, cols: number): SheetRange | null {
  if (!isObj(r)) return null;
  const startRow = int(r.startRow, 0, rows - 1);
  const endRow = int(r.endRow, 0, rows - 1);
  const startColumn = int(r.startColumn, 0, cols - 1);
  const endColumn = int(r.endColumn, 0, cols - 1);
  if (startRow === undefined || endRow === undefined || startColumn === undefined || endColumn === undefined) return null;
  if (endRow < startRow || endColumn < startColumn || (endRow === startRow && endColumn === startColumn)) return null;
  return { startRow, endRow, startColumn, endColumn };
}

function cleanTab(raw: unknown, id: string, index: number, budget: { cells: number }): SheetTab {
  const t = isObj(raw) ? raw : {};
  const rowCount = int(t.rowCount, 1, SHEET_LIMITS.rows) ?? 1000;
  const columnCount = int(t.columnCount, 1, SHEET_LIMITS.columns) ?? 26;
  const cellData: SheetCellData = {};
  let maxRow = -1;
  let maxCol = -1;
  if (isObj(t.cellData)) {
    for (const [rk, row] of Object.entries(t.cellData)) {
      const r = Number(rk);
      if (!Number.isInteger(r) || r < 0 || r >= SHEET_LIMITS.rows || !isObj(row)) continue;
      for (const [ck, cell] of Object.entries(row)) {
        const c = Number(ck);
        if (!Number.isInteger(c) || c < 0 || c >= SHEET_LIMITS.columns) continue;
        const clean = cleanCell(cell);
        if (!clean) continue;
        if (--budget.cells < 0) throw new UserFacingError(`A spreadsheet can hold up to ${SHEET_LIMITS.cells.toLocaleString("en-IN")} cells.`);
        (cellData[r] ??= {})[c] = clean;
        if (r > maxRow) maxRow = r;
        if (c > maxCol) maxCol = c;
      }
    }
  }
  const rows = Math.max(rowCount, maxRow + 1);
  const cols = Math.max(columnCount, maxCol + 1);
  const mergeData = (Array.isArray(t.mergeData) ? t.mergeData : [])
    .slice(0, SHEET_LIMITS.merges)
    .map((r) => cleanRange(r, rows, cols))
    .filter((r): r is SheetRange => !!r);
  const rowData: NonNullable<SheetTab["rowData"]> = {};
  if (isObj(t.rowData)) {
    for (const [k, v] of Object.entries(t.rowData)) {
      const r = Number(k);
      if (!Number.isInteger(r) || r < 0 || r >= rows || !isObj(v)) continue;
      const row = tidy({ h: num(v.h, 0, 2000), hd: flag(v.hd), ia: flag(v.ia), ah: num(v.ah, 0, 2000) });
      if (Object.keys(row).length) rowData[r] = row;
    }
  }
  const columnData: NonNullable<SheetTab["columnData"]> = {};
  if (isObj(t.columnData)) {
    for (const [k, v] of Object.entries(t.columnData)) {
      const c = Number(k);
      if (!Number.isInteger(c) || c < 0 || c >= cols || !isObj(v)) continue;
      const col = tidy({ w: num(v.w, 0, 3000), hd: flag(v.hd) });
      if (Object.keys(col).length) columnData[c] = col;
    }
  }
  const f = isObj(t.freeze) ? t.freeze : null;
  const freeze = f
    ? { xSplit: int(f.xSplit, 0, cols) ?? 0, ySplit: int(f.ySplit, 0, rows) ?? 0, startRow: int(f.startRow, -1, rows) ?? -1, startColumn: int(f.startColumn, -1, cols) ?? -1 }
    : undefined;
  const header = (h: unknown, key: "width" | "height") =>
    isObj(h) ? tidy({ [key]: num(h[key], 0, 500), hidden: flag(h.hidden) } as Record<string, number | undefined>) : undefined;
  return tidy({
    id,
    name: cleanTabName(t.name, `Sheet${index + 1}`),
    tabColor: color(t.tabColor),
    hidden: flag(t.hidden),
    rowCount: rows,
    columnCount: cols,
    zoomRatio: num(t.zoomRatio, 0.1, 4),
    freeze,
    scrollTop: num(t.scrollTop, 0, 1e7),
    scrollLeft: num(t.scrollLeft, 0, 1e7),
    defaultColumnWidth: num(t.defaultColumnWidth, 1, 3000),
    defaultRowHeight: num(t.defaultRowHeight, 1, 2000),
    mergeData,
    cellData,
    rowData,
    columnData,
    rowHeader: header(t.rowHeader, "width") as SheetTab["rowHeader"],
    columnHeader: header(t.columnHeader, "height") as SheetTab["columnHeader"],
    showGridlines: flag(t.showGridlines),
    rightToLeft: flag(t.rightToLeft),
  }) as SheetTab;
}

/** The hyperlink plugin's links: only https / http / mailto (and links to places inside the sheet, "#…"). */
function cleanResource(name: string, data: string): string | null {
  if (data.length > SHEET_LIMITS.resourceBytes) return null;
  // Comments live in sheet_comments, not in the workbook (the editor adds them when it opens the sheet).
  if (name === SHEET_COMMENT_RESOURCE) return null;
  if (name !== "SHEET_HYPER_LINK_PLUGIN") return data;
  try {
    const parsed = JSON.parse(data) as unknown;
    const walk = (x: unknown): unknown => {
      if (Array.isArray(x)) return x.map(walk).filter((y) => y !== undefined);
      if (isObj(x)) {
        if (typeof x.payload === "string" && !SAFE_URL.test(x.payload) && !x.payload.startsWith("#")) return undefined;
        return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, walk(v)]));
      }
      return x;
    };
    return JSON.stringify(walk(parsed));
  } catch {
    return null;
  }
}

/**
 * Checks and cleans a workbook snapshot from anywhere (the editor, the MCP, an import). Throws a UserFacingError when it
 * can't be a workbook or is too big; otherwise returns a copy with only known keys.
 */
export function cleanWorkbook(input: unknown): Workbook {
  if (!isObj(input)) throw new UserFacingError("That isn't a spreadsheet.");
  const rawSheets = isObj(input.sheets) ? input.sheets : {};
  const order = (Array.isArray(input.sheetOrder) ? input.sheetOrder : Object.keys(rawSheets)).filter(
    (id, i, all): id is string => typeof id === "string" && ID.test(id) && isObj(rawSheets[id]) && all.indexOf(id) === i,
  );
  if (!order.length) throw new UserFacingError("A spreadsheet needs at least one tab.");
  if (order.length > SHEET_LIMITS.tabs) throw new UserFacingError(`A spreadsheet can have up to ${SHEET_LIMITS.tabs} tabs.`);
  const budget = { cells: SHEET_LIMITS.cells };
  const sheets: Record<string, SheetTab> = {};
  const names = new Set<string>();
  order.forEach((id, i) => {
    const tab = cleanTab(rawSheets[id], id, i, budget);
    let name = tab.name;
    for (let n = 2; names.has(name.toLowerCase()); n++) name = `${tab.name} (${n})`;
    names.add(name.toLowerCase());
    sheets[id] = { ...tab, name };
  });
  const styles: Workbook["styles"] = {};
  if (isObj(input.styles)) {
    let n = 0;
    for (const [k, v] of Object.entries(input.styles)) {
      if (!ID.test(k) || !isObj(v)) continue;
      if (++n > SHEET_LIMITS.styles) break;
      styles[k] = cleanStyle(v);
    }
  }
  const resources = (Array.isArray(input.resources) ? input.resources : [])
    .map((r) => {
      if (!isObj(r) || typeof r.name !== "string" || !RESOURCE_NAME.test(r.name) || typeof r.data !== "string") return null;
      const data = cleanResource(r.name, r.data);
      return data === null ? null : { name: r.name, data };
    })
    .filter((r): r is { name: string; data: string } => !!r);
  const wb: Workbook = tidy({
    id: typeof input.id === "string" && ID.test(input.id) ? input.id : sheetId(),
    name: typeof input.name === "string" ? input.name.slice(0, 200) : "",
    appVersion: typeof input.appVersion === "string" ? input.appVersion.slice(0, 20) : undefined,
    locale: typeof input.locale === "string" && /^[a-zA-Z-]{2,10}$/.test(input.locale) ? input.locale : undefined,
    styles,
    sheetOrder: order,
    sheets,
    resources: resources.length ? resources : undefined,
  });
  if (JSON.stringify(wb).length > SHEET_LIMITS.totalBytes) throw new UserFacingError("This spreadsheet is too big to save (over 10 MB). Split it into smaller sheets.");
  return wb;
}

// ── A1 notation ───────────────────────────────────────────────────────────────────────────────────────────────────

/** 0 → "A", 25 → "Z", 26 → "AA". */
export function columnLetters(index: number): string {
  let n = index + 1;
  let s = "";
  while (n > 0) {
    const m = (n - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/** "A" → 0, "AA" → 26. */
export function columnIndex(letters: string): number {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

export function cellName(row: number, column: number): string {
  return `${columnLetters(column)}${row + 1}`;
}

export type A1 = { tab: string | null; range: SheetRange; /** The part after the tab, e.g. "A1:D20". */ a1: string };

/**
 * Parses "A1", "A1:D20", "B:B", "3:5", "Sheet1!A1:D20" or "'My tab'!B2". Whole columns and rows run to `bounds`
 * (the tab's size, default 1000 × 26).
 */
export function parseA1(input: string, bounds: { rows: number; columns: number } = { rows: 1000, columns: 26 }): A1 {
  const raw = input.trim();
  let tab: string | null = null;
  let ref = raw;
  const bang = raw.lastIndexOf("!");
  if (bang > 0) {
    let t = raw.slice(0, bang).trim();
    if (t.startsWith("'") && t.endsWith("'")) t = t.slice(1, -1).replace(/''/g, "'");
    tab = t;
    ref = raw.slice(bang + 1).trim();
  }
  const part = (s: string) => {
    const m = /^\$?([A-Za-z]{1,3})?\$?(\d{1,7})?$/.exec(s);
    if (!m || (!m[1] && !m[2])) return null;
    return { col: m[1] ? columnIndex(m[1]) : null, row: m[2] ? Number(m[2]) - 1 : null };
  };
  const [a, b] = ref.split(":");
  const p = a ? part(a) : null;
  const q = b !== undefined ? part(b) : p;
  if (!p || !q || (b !== undefined && (p.col === null) !== (q.col === null)) || (b !== undefined && (p.row === null) !== (q.row === null)))
    throw new UserFacingError(`"${input}" isn't a range. Use A1 notation, like A1:D20 or 'Sheet 1'!B2.`);
  if (b === undefined && (p.col === null || p.row === null)) throw new UserFacingError(`"${input}" isn't a cell. Use A1 notation, like B2.`);
  const startRow = p.row ?? 0;
  const endRow = q.row ?? bounds.rows - 1;
  const startColumn = p.col ?? 0;
  const endColumn = q.col ?? bounds.columns - 1;
  const range = {
    startRow: Math.min(startRow, endRow),
    endRow: Math.max(startRow, endRow),
    startColumn: Math.min(startColumn, endColumn),
    endColumn: Math.max(startColumn, endColumn),
  };
  if (range.endRow >= SHEET_LIMITS.rows || range.endColumn >= SHEET_LIMITS.columns) throw new UserFacingError(`"${input}" is outside the sheet.`);
  return { tab, range, a1: `${cellName(range.startRow, range.startColumn)}:${cellName(range.endRow, range.endColumn)}` };
}

export function rangeA1(r: SheetRange): string {
  const a = cellName(r.startRow, r.startColumn);
  const b = cellName(r.endRow, r.endColumn);
  return a === b ? a : `${a}:${b}`;
}

// ── Reading ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** The plain text of a cell: its value, or the text of its rich text. */
export function cellText(c: SheetCell | undefined): string {
  if (!c) return "";
  if (c.v !== undefined && c.v !== null) return String(c.v);
  const body = c.p && isObj(c.p.body) ? c.p.body : null;
  if (body && typeof body.dataStream === "string") return body.dataStream.replace(/\r\n$/, "").replace(/[\r\n]+/g, " ");
  return "";
}

/** The used range of a tab (null when it's empty). */
export function usedRange(tab: SheetTab): SheetRange | null {
  let endRow = -1;
  let endColumn = -1;
  for (const [rk, row] of Object.entries(tab.cellData)) {
    for (const [ck, cell] of Object.entries(row)) {
      if (cell.v === undefined && cell.f === undefined && !cell.p) continue;
      endRow = Math.max(endRow, Number(rk));
      endColumn = Math.max(endColumn, Number(ck));
    }
  }
  return endRow < 0 ? null : { startRow: 0, endRow, startColumn: 0, endColumn };
}

/** Finds a tab by name (any case) or id; null name → the first visible tab. */
export function findTab(wb: Workbook, name: string | null | undefined): SheetTab {
  if (!name) {
    const id = wb.sheetOrder.find((i) => !wb.sheets[i]?.hidden) ?? wb.sheetOrder[0]!;
    return wb.sheets[id]!;
  }
  const lower = name.trim().toLowerCase();
  const tab = Object.values(wb.sheets).find((t) => t.name.toLowerCase() === lower) ?? wb.sheets[name];
  if (!tab) throw new UserFacingError(`There's no tab called "${name}". Tabs: ${wb.sheetOrder.map((i) => wb.sheets[i]!.name).join(", ")}.`);
  return tab;
}

/** For search and previews: tab names and the first cells' text, up to about 20,000 characters. */
export function workbookText(wb: Workbook): string {
  const parts: string[] = [];
  let size = 0;
  for (const id of wb.sheetOrder) {
    const tab = wb.sheets[id]!;
    parts.push(tab.name);
    const rows = Object.keys(tab.cellData).map(Number).sort((a, b) => a - b);
    for (const r of rows) {
      const row = tab.cellData[r]!;
      const line = Object.keys(row)
        .map(Number)
        .sort((a, b) => a - b)
        .map((c) => cellText(row[c]))
        .filter(Boolean)
        .join(" ");
      if (!line) continue;
      parts.push(line);
      size += line.length;
      if (size > 20_000) break;
    }
    if (size > 20_000) break;
  }
  return parts.join("\n").slice(0, 20_000);
}

/** JSON with object keys sorted, for comparing snapshots (the database stores jsonb with its own key order). */
export function stableJson(x: unknown): string {
  if (x === undefined) return "undefined";
  if (x === null || typeof x !== "object") return JSON.stringify(x);
  if (Array.isArray(x)) return `[${x.map((v) => (v === undefined ? "null" : stableJson(v))).join(",")}]`;
  const o = x as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`)
    .join(",")}}`;
}

// ── Comments in the editor ────────────────────────────────────────────────────────────────────────────────────────

/** Univer's comment plugin keeps its threads in this workbook resource; the editor fills it from sheet_comments. */
export const SHEET_COMMENT_RESOURCE = "SHEET_UNIVER_THREAD_COMMENT_PLUGIN";

export type SheetCommentView = {
  id: string;
  body: string;
  createdBy: string | null;
  createdByName: string;
  createdAt: string;
  editedAt: string | null;
};
export type SheetCommentThreadView = SheetCommentView & { tabId: string; cell: string; resolved: boolean; replies: SheetCommentView[] };

const pad = (n: number) => String(n).padStart(2, "0");
/** Univer's comment time format ("2026/12/08 14:05", local time). */
const commentTime = (iso: string) => {
  const d = new Date(iso);
  return `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
/** A comment's text as a Univer document body. */
export const commentBody = (text: string) => {
  const t = text.replace(/\r\n?/g, "\n").replace(/\n/g, "\r");
  const dataStream = `${t}\r\n`;
  const paragraphs = [...dataStream.matchAll(/\r/g)].map((m) => ({ startIndex: m.index! }));
  return { dataStream, paragraphs };
};
/** A Univer document body's plain text. */
export function commentText(body: unknown): string {
  const ds = isObj(body) && typeof body.dataStream === "string" ? body.dataStream : "";
  return ds.replace(/\r\n$/, "").replace(/[\r\n]+$/, "").replace(/\r/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f]/g, "").trim();
}

/** The workbook with its comment threads, for the editor (threads on tabs that no longer exist are left out). */
export function withSheetComments(wb: Workbook, threads: SheetCommentThreadView[]): Workbook {
  const bySub: Record<string, unknown[]> = {};
  for (const t of threads) {
    if (!wb.sheets[t.tabId]) continue;
    const item = (c: SheetCommentView, parentId?: string) => ({
      id: c.id,
      threadId: t.id,
      ref: t.cell,
      dT: commentTime(c.createdAt),
      ...(c.editedAt ? { updateT: commentTime(c.editedAt), updated: true } : {}),
      personId: c.createdBy ?? "unknown",
      authorName: c.createdByName,
      text: commentBody(c.body),
      unitId: wb.id,
      subUnitId: t.tabId,
      ...(parentId ? { parentId } : {}),
    });
    (bySub[t.tabId] ??= []).push({ ...item(t), resolved: t.resolved, children: t.replies.map((r) => item(r, t.id)) });
  }
  const resources = (wb.resources ?? []).filter((r) => r.name !== SHEET_COMMENT_RESOURCE);
  return { ...wb, resources: [...resources, { name: SHEET_COMMENT_RESOURCE, data: JSON.stringify(bySub) }] };
}

/** Where each comment thread is in a snapshot from the editor (Univer moves them when rows or columns change). */
export function sheetCommentPlaces(snapshot: unknown): Record<string, { tabId: string; cell: string }> {
  const out: Record<string, { tabId: string; cell: string }> = {};
  const res = isObj(snapshot) && Array.isArray(snapshot.resources) ? snapshot.resources.find((r) => isObj(r) && r.name === SHEET_COMMENT_RESOURCE) : null;
  if (!isObj(res) || typeof res.data !== "string") return out;
  let parsed: unknown;
  try {
    parsed = JSON.parse(res.data);
  } catch {
    return out;
  }
  if (!isObj(parsed)) return out;
  for (const [tabId, list] of Object.entries(parsed)) {
    if (!ID.test(tabId) || !Array.isArray(list)) continue;
    for (const c of list) {
      if (!isObj(c) || typeof c.threadId !== "string" || typeof c.ref !== "string") continue;
      const cell = c.ref.toUpperCase();
      if (/^[0-9a-f-]{36}$/i.test(c.threadId) && /^[A-Z]{1,3}[1-9][0-9]{0,5}$/.test(cell)) out[c.threadId.toLowerCase()] = { tabId, cell };
    }
  }
  return out;
}
