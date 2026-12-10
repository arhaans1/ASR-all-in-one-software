import { stableJson, type SheetTab, type Workbook } from "./sheet-format";

/**
 * Three-way merge of spreadsheet snapshots (docs/SHEETS.md "Conflict-safe editing"). When someone else saved while you
 * were editing, `base` is what you started from, `mine` your version and `theirs` the saved one. Cells and settings only
 * one side changed are taken from that side; where both changed the same cell differently, yours wins and it's counted
 * in `conflicts`, so the editor can say so.
 */

const same = (a: unknown, b: unknown) => a === b || stableJson(a) === stableJson(b);

function pick<T>(base: T, mine: T, theirs: T, onConflict: () => void): T {
  if (same(mine, base)) return theirs;
  if (same(theirs, base) || same(mine, theirs)) return mine;
  onConflict();
  return mine;
}

/** Merges two records key by key (cells in a row, row heights, column widths). */
function mergeRecord<V>(
  base: Record<string, V> | undefined,
  mine: Record<string, V> | undefined,
  theirs: Record<string, V> | undefined,
  onConflict: () => void,
): Record<string, V> {
  const out: Record<string, V> = {};
  const keys = new Set([...Object.keys(base ?? {}), ...Object.keys(mine ?? {}), ...Object.keys(theirs ?? {})]);
  for (const k of keys) {
    const v = pick(base?.[k], mine?.[k], theirs?.[k], onConflict);
    if (v !== undefined) out[k] = v;
  }
  return out;
}

function mergeCells(base: SheetTab["cellData"] | undefined, mine: SheetTab["cellData"], theirs: SheetTab["cellData"], onConflict: () => void) {
  const out: SheetTab["cellData"] = {};
  const rows = new Set([...Object.keys(base ?? {}), ...Object.keys(mine), ...Object.keys(theirs)]);
  for (const r of rows) {
    const b = base?.[r];
    const m = mine[r];
    const t = theirs[r];
    let row;
    if (same(m, b)) row = t;
    else if (same(t, b)) row = m;
    else row = mergeRecord(b, m, t, onConflict);
    if (row && Object.keys(row).length) out[r] = row;
  }
  return out;
}

const TAB_KEYS = [
  "name",
  "tabColor",
  "hidden",
  "rowCount",
  "columnCount",
  "zoomRatio",
  "freeze",
  "defaultColumnWidth",
  "defaultRowHeight",
  "mergeData",
  "rowHeader",
  "columnHeader",
  "showGridlines",
  "rightToLeft",
] as const;

function mergeTab(base: SheetTab | undefined, mine: SheetTab, theirs: SheetTab, onConflict: () => void): SheetTab {
  if (!base) return mine; // Both added a tab with the same id: can't happen with random ids, but keep yours.
  const out = { ...theirs } as Record<string, unknown>;
  for (const k of TAB_KEYS) {
    const v = pick(base[k], mine[k], theirs[k], onConflict);
    if (v === undefined) delete out[k];
    else out[k] = v;
  }
  out.cellData = mergeCells(base.cellData, mine.cellData, theirs.cellData, onConflict);
  out.rowData = mergeRecord(base.rowData, mine.rowData, theirs.rowData, onConflict);
  out.columnData = mergeRecord(base.columnData, mine.columnData, theirs.columnData, onConflict);
  // A merged layout must fit the merged cells.
  const t = out as unknown as SheetTab;
  const maxRow = Math.max(-1, ...Object.keys(t.cellData).map(Number));
  const maxCol = Math.max(-1, ...Object.values(t.cellData).flatMap((row) => Object.keys(row).map(Number)));
  t.rowCount = Math.max(t.rowCount, maxRow + 1);
  t.columnCount = Math.max(t.columnCount, maxCol + 1);
  return t;
}

export function mergeSheetSnapshots(base: Workbook, mine: Workbook, theirs: Workbook): { data: Workbook; conflicts: number } {
  let conflicts = 0;
  const onConflict = () => void conflicts++;
  const deleted = new Set(base.sheetOrder.filter((id) => !mine.sheets[id] || !theirs.sheets[id]));
  // Their order, with tabs you added put after the tab they followed in yours.
  const order = theirs.sheetOrder.filter((id) => !deleted.has(id));
  mine.sheetOrder.forEach((id, i) => {
    if (base.sheets[id] || order.includes(id)) return;
    const before = mine.sheetOrder.slice(0, i).reverse().find((x) => order.includes(x));
    order.splice(before ? order.indexOf(before) + 1 : 0, 0, id);
  });
  const sheets: Workbook["sheets"] = {};
  for (const id of order) {
    const m = mine.sheets[id];
    const t = theirs.sheets[id];
    sheets[id] = m && t ? mergeTab(base.sheets[id], m, t, onConflict) : (m ?? t)!;
  }
  // Two tabs may have ended up with the same name.
  const names = new Set<string>();
  for (const id of order) {
    const tab = sheets[id]!;
    let name = tab.name;
    for (let n = 2; names.has(name.toLowerCase()); n++) name = `${tab.name} (${n})`;
    names.add(name.toLowerCase());
    if (name !== tab.name) sheets[id] = { ...tab, name };
  }
  const resources = mergeRecord(
    Object.fromEntries((base.resources ?? []).map((r) => [r.name, r.data])),
    Object.fromEntries((mine.resources ?? []).map((r) => [r.name, r.data])),
    Object.fromEntries((theirs.resources ?? []).map((r) => [r.name, r.data])),
    onConflict,
  );
  const data: Workbook = {
    ...theirs,
    styles: { ...theirs.styles, ...mine.styles },
    sheetOrder: order.length ? order : theirs.sheetOrder,
    sheets: order.length ? sheets : theirs.sheets,
    resources: Object.entries(resources).map(([name, d]) => ({ name, data: d })),
  };
  if (!data.resources?.length) delete data.resources;
  return { data, conflicts };
}
