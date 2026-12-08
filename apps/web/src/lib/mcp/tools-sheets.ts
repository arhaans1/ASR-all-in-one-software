import "server-only";
import {
  addSheetComment,
  addSheetTab,
  appendSheetRows,
  changeSheet,
  clearSheetRange,
  createSheet,
  decodeBase64File,
  deleteSheetComment,
  deleteSheetForever,
  editSheetComment,
  downloadPublicFile,
  downloadSheetFile,
  deleteSheetTab,
  duplicateSheet,
  findReplaceInSheet,
  formatSheetRange,
  getSheet,
  importSheetFile,
  listSheetComments,
  listSheets,
  listSheetVersions,
  moveSheet,
  moveSheetTab,
  nameCurrentSheetVersion,
  rangeA1,
  readSheetRange,
  renameSheet,
  renameSheetTab,
  restoreSheetVersion,
  setSheetBinned,
  setSheetCommentResolved,
  sheetOfComment,
  type SheetCommentItem,
  setSheetLayout,
  SHEET_FILE_MAX_BYTES,
  sheetFileName,
  sortSheetRange,
  UserFacingError,
  usedRange,
  workbookToCsv,
  workbookToXlsx,
  writeSheetRange,
  XLSX_MIME,
  type Workbook,
} from "@asr/core";
import { z } from "zod";
import { docAccess } from "@/lib/docs";
import { requireModuleAccess } from "./access";
import { iso, subArg, type McpCtx, type ToolFn } from "./context";

const sheetIdArg = z.uuid().describe("Sheet id from list_sheets or create_sheet");
const tabArg = z.string().max(100).optional().describe("Tab name (default: the first tab). A range like 'Tab name'!A1 names the tab too");
const cellValue = z.union([z.string().max(50_000), z.number(), z.boolean(), z.null()]);
const gridArg = z
  .array(z.array(cellValue).max(1000))
  .min(1)
  .max(20_000)
  .describe('Rows of cells. Strings starting with "=" are formulas (e.g. "=SUM(B2:B9)"); numeric strings become numbers; null or "" empties a cell');
const formatArg = z
  .object({
    bold: z.boolean().optional(),
    italic: z.boolean().optional(),
    underline: z.boolean().optional(),
    strikethrough: z.boolean().optional(),
    fontSize: z.number().min(6).max(96).optional(),
    fontFamily: z.string().max(60).optional(),
    fontColor: z.string().max(7).nullable().optional().describe("Hex colour like #1d4ed8; null resets"),
    background: z.string().max(7).nullable().optional().describe("Fill colour (hex); null removes it"),
    numberFormat: z.string().max(100).optional().describe("plain, number, integer, currency (₹), currency_usd, percent, date, datetime, time, text, or a pattern like #,##0.0"),
    horizontalAlign: z.enum(["left", "center", "right"]).optional(),
    verticalAlign: z.enum(["top", "middle", "bottom"]).optional(),
    wrap: z.boolean().optional(),
    borders: z
      .object({
        sides: z.enum(["all", "outside", "inside", "top", "bottom", "left", "right", "horizontal", "vertical", "none"]).optional(),
        style: z.enum(["thin", "medium", "thick", "dashed", "dotted", "double"]).optional(),
        color: z.string().max(7).optional(),
      })
      .optional(),
  })
  .describe("Only the settings given change");

/**
 * Sheets as tools (docs/SHEETS.md "MCP"): the same spreadsheets people edit in the app. Ranges use A1 notation; changes
 * run on the same engine as the editor (formulas recalculate) and save with a revision check, so someone editing at the
 * same time gets them merged in. Runs as the person (row-level security: docs.view reads, docs.edit writes, docs.delete
 * bins), and the audit trigger logs it.
 */
export function sheetTools(tool: ToolFn, ctx: McpCtx, deps: { download?: typeof downloadPublicFile } = {}) {
  async function account(subAccountId: string | undefined, need: "view" | "edit" | "delete") {
    const a = await ctx.account(subAccountId);
    requireModuleAccess(a, "docs");
    const can = docAccess(a);
    if (need === "edit" && !can.edit) throw new UserFacingError("You can read sheets in this client account but not change them.");
    if (need === "delete" && !can.delete) throw new UserFacingError("Only people who can delete docs and sheets can do that.");
    return a;
  }
  const url = (sub: string, id: string) => `${ctx.origin}/s/${sub}/sheets/${id}`;
  const tabsOut = (data: Workbook) =>
    data.sheetOrder.map((id) => {
      const t = data.sheets[id]!;
      const used = usedRange(t);
      return {
        name: t.name,
        usedRange: used ? rangeA1(used) : null,
        rows: t.rowCount,
        columns: t.columnCount,
        frozenRows: t.freeze?.ySplit ?? 0,
        frozenColumns: t.freeze?.xSplit ?? 0,
        hidden: !!t.hidden,
      };
    });

  async function out(sub: string, id: string) {
    const s = await ctx.as((tx) => getSheet(tx, sub, id));
    if (!s) throw new UserFacingError("No sheet with that id in this client account.");
    return {
      id: s.id,
      title: s.title,
      revision: s.revision,
      source: s.source,
      inBin: !!s.archivedAt,
      folderId: s.folderId,
      libraryFolder: s.libraryFolder,
      createdBy: s.createdByName,
      updatedBy: s.updatedByName,
      createdAt: iso(s.createdAt),
      updatedAt: iso(s.editedAt),
      tabs: tabsOut(s.data),
      url: url(sub, s.id),
    };
  }

  /** Runs a change on the sheet (as the person) and returns what changed with the new revision. */
  async function change<R extends { data: Workbook }>(subAccountId: string | undefined, sheetId: string, fn: (data: Workbook) => R | Promise<R>) {
    const a = await account(subAccountId, "edit");
    const { data, ...result } = await ctx.as((tx) => changeSheet(tx, a.scope, sheetId, fn));
    void data;
    return { id: sheetId, ...result, url: url(a.scope.subAccountId, sheetId) };
  }

  tool(
    "list_sheets",
    "A client account's spreadsheets (made in the app or by AI apps), newest change first, with a preview of their cells. query searches titles and cell text; in_bin lists the bin instead.",
    {
      ...subArg,
      query: z.string().max(100).optional(),
      in_bin: z.boolean().optional(),
      folder_id: z.uuid().optional().describe("Only sheets in this Library folder"),
      limit: z.number().int().min(1).max(200).optional(),
    },
    async ({ sub_account_id, query, in_bin, folder_id, limit }) => {
      const a = await account(sub_account_id, "view");
      const sub = a.scope.subAccountId;
      const rows = await ctx.as((tx) => listSheets(tx, sub, { query, bin: in_bin, folderId: folder_id, limit }));
      return {
        sheets: rows.map((s) => ({ id: s.id, title: s.title, tabs: s.tabs, preview: s.snippet, folderId: s.folderId, updatedAt: iso(s.editedAt), updatedBy: s.updatedByName, url: url(sub, s.id) })),
        sheetsUrl: `${ctx.origin}/s/${sub}/sheets`,
      };
    },
    { readOnly: true },
  );

  tool(
    "get_sheet",
    "A sheet's details: title, revision, and its tabs (name, used range, size, frozen rows and columns). Read cells with read_range.",
    { ...subArg, sheet_id: sheetIdArg },
    async ({ sub_account_id, sheet_id }) => {
      const a = await account(sub_account_id, "view");
      return out(a.scope.subAccountId, sheet_id);
    },
    { readOnly: true },
  );

  tool(
    "create_sheet",
    "Create a spreadsheet, optionally with tab names, starting values for the first tab (a header row and data; formulas start with \"=\"), and a Library folder. Returns its id, tabs and link.",
    {
      ...subArg,
      title: z.string().max(200).optional(),
      tabs: z.array(z.string().max(100)).max(50).optional().describe("Tab names (default one tab, Sheet1)"),
      values: gridArg.optional().describe("Rows for the first tab, from A1"),
      folder_id: z.uuid().optional().describe("A Library folder to put the sheet in"),
      library_folder: z.string().regex(/^[a-z_]{1,40}$/).optional().describe("The Library's top-level folder key (e.g. brand)"),
    },
    async ({ sub_account_id, title, tabs, values, folder_id, library_folder }) => {
      const a = await account(sub_account_id, "edit");
      const sub = a.scope.subAccountId;
      const id = await ctx.as(async (tx) => {
        const made = await createSheet(tx, a.scope, { title, tabs, source: "mcp", folderId: folder_id ?? null, libraryFolder: library_folder ?? null });
        if (values?.length) await changeSheet(tx, a.scope, made.id, (data) => writeSheetRange(data, { range: "A1", values }));
        return made.id;
      });
      return { created: true, ...(await out(sub, id)) };
    },
  );

  tool(
    "import_sheet",
    "Import a spreadsheet as a new sheet: an Excel file (.xlsx) or CSV, up to 10 MB, from a link (a Google Sheets link shared as \"Anyone with the link\", a Google Drive or Dropbox share link, or a direct https link), from base64, or CSV as text. Tabs, values, formulas, number formats, fonts, colours, borders, alignment, merged cells, column widths, frozen rows and links come in; charts, images and conditional formatting don't (warnings say so). Returns the new sheet's id, tabs and link.",
    {
      ...subArg,
      url: z.string().max(2000).optional().describe("Google Sheets link, Drive/Dropbox share link to an .xlsx or .csv, or a public https link"),
      base64: z.string().max(14_000_000).optional().describe("The .xlsx or .csv file as base64 (a data: prefix is fine)"),
      csv: z.string().max(10_000_000).optional().describe("CSV (or tab-separated) text"),
      file_name: z.string().max(200).optional().describe("The file's name, e.g. Leads.xlsx (names the sheet when there's no title)"),
      title: z.string().max(200).optional().describe("The sheet's title (default: the file's name)"),
      folder_id: z.uuid().optional().describe("A Library folder to put the sheet in"),
      library_folder: z.string().regex(/^[a-z_]{1,40}$/).optional().describe("The Library's top-level folder key (e.g. brand)"),
    },
    async ({ sub_account_id, url: link, base64, csv, file_name, title, folder_id, library_folder }) => {
      const a = await account(sub_account_id, "edit");
      const sub = a.scope.subAccountId;
      if ([link, base64, csv].filter((x) => x !== undefined && x !== "").length !== 1) throw new UserFacingError("Pass one of url, base64 or csv.");
      const got = link
        ? await downloadSheetFile(link, deps.download)
        : base64
          ? { data: decodeBase64File(base64), name: "" }
          : { data: Buffer.from(csv!, "utf8"), name: "Imported.csv" };
      if (got.data.length > SHEET_FILE_MAX_BYTES) throw new UserFacingError("Spreadsheet files can be up to 10 MB.");
      const name = (file_name?.trim() || got.name || "").replace(/[\u0000-\u001f]/g, "").slice(0, 200);
      const imported = await importSheetFile(got.data, csv !== undefined && !/\.(csv|tsv|txt)$/i.test(name) ? `${name || "Imported"}.csv` : name);
      const id = await ctx.as(async (tx) =>
        (await createSheet(tx, a.scope, { title: title?.trim() || imported.title, data: imported.data, source: imported.source, folderId: folder_id ?? null, libraryFolder: library_folder ?? null })).id,
      );
      return { created: true, format: imported.source, warnings: imported.warnings, ...(await out(sub, id)) };
    },
  );

  tool(
    "export_sheet",
    "Export a sheet as a file: xlsx (Excel, every tab, with formulas and formatting) or csv (one tab, as the cells show). Returns base64 with the file name and type, plus a download link for people signed in to the app. CSV also comes back as text.",
    { ...subArg, sheet_id: sheetIdArg, format: z.enum(["xlsx", "csv"]).describe("xlsx (Excel) or csv"), tab: tabArg.describe("For csv: the tab (default: the first tab)") },
    async ({ sub_account_id, sheet_id, format, tab }) => {
      const a = await account(sub_account_id, "view");
      const sub = a.scope.subAccountId;
      const s = await ctx.as((tx) => getSheet(tx, sub, sheet_id));
      if (!s) throw new UserFacingError("No sheet with that id in this client account.");
      const downloadUrl = `${url(sub, s.id)}/export?${new URLSearchParams({ format, ...(tab ? { tab } : {}) })}`;
      if (format === "xlsx") {
        const file = await workbookToXlsx(s.data, { title: s.title });
        if (file.length > 8 * 1024 * 1024) throw new UserFacingError(`The Excel file is over 8 MB, too big to send here. Download it in the app: ${downloadUrl}`);
        return { id: s.id, title: s.title, revision: s.revision, format, fileName: sheetFileName(s.title, "xlsx"), mimeType: XLSX_MIME, sizeBytes: file.length, base64: file.toString("base64"), downloadUrl };
      }
      const { csv, tab: tabName } = await workbookToCsv(s.data, { tab: tab ?? null });
      const file = Buffer.from(`\uFEFF${csv}`, "utf8");
      if (file.length > 8 * 1024 * 1024) throw new UserFacingError(`The CSV is over 8 MB, too big to send here. Download it in the app: ${downloadUrl}`);
      return {
        id: s.id,
        title: s.title,
        revision: s.revision,
        format,
        tab: tabName,
        fileName: sheetFileName(s.title, "csv", s.data.sheetOrder.length > 1 ? tabName : undefined),
        mimeType: "text/csv",
        sizeBytes: file.length,
        csv: csv.length <= 200_000 ? csv : undefined,
        base64: file.toString("base64"),
        downloadUrl,
      };
    },
    { readOnly: true },
  );

  tool(
    "update_sheet",
    "Rename a sheet, or move it to a Library folder (folder_id null takes it out of folders).",
    {
      ...subArg,
      sheet_id: sheetIdArg,
      title: z.string().min(1).max(200).optional(),
      folder_id: z.uuid().nullable().optional(),
      library_folder: z.string().regex(/^[a-z_]{1,40}$/).nullable().optional(),
    },
    async ({ sub_account_id, sheet_id, title, folder_id, library_folder }) => {
      const a = await account(sub_account_id, "edit");
      const sub = a.scope.subAccountId;
      await ctx.as(async (tx) => {
        if (title !== undefined) await renameSheet(tx, a.scope, sheet_id, title);
        if (folder_id !== undefined || library_folder !== undefined) {
          const s = await getSheet(tx, sub, sheet_id);
          if (!s) throw new UserFacingError("No sheet with that id in this client account.");
          await moveSheet(tx, a.scope, sheet_id, { folderId: folder_id === undefined ? s.folderId : folder_id, libraryFolder: library_folder === undefined ? s.libraryFolder : library_folder });
        }
      });
      return out(sub, sheet_id);
    },
  );

  tool(
    "read_range",
    "Read cells from a sheet: values (numbers stay numbers; formulas give their result), display (as shown, with number formats) and formulas. range is A1 notation (A1:D20, B:B, 'Tab'!A1:C5); without it, the tab's used range. Up to max_cells (default 5,000) at a time.",
    { ...subArg, sheet_id: sheetIdArg, range: z.string().max(100).optional(), tab: tabArg, max_cells: z.number().int().min(1).max(50_000).optional() },
    async ({ sub_account_id, sheet_id, range, tab, max_cells }) => {
      const a = await account(sub_account_id, "view");
      const s = await ctx.as((tx) => getSheet(tx, a.scope.subAccountId, sheet_id));
      if (!s) throw new UserFacingError("No sheet with that id in this client account.");
      return { id: s.id, revision: s.revision, ...(await readSheetRange(s.data, { tab, range, maxCells: max_cells })) };
    },
    { readOnly: true },
  );

  tool(
    "write_range",
    "Write values and formulas into a sheet, starting at the top-left cell of range (e.g. A1, or 'Leads'!B2). The tab grows if needed. Formulas recalculate. Returns the range written.",
    { ...subArg, sheet_id: sheetIdArg, range: z.string().max(100), tab: tabArg, values: gridArg },
    async ({ sub_account_id, sheet_id, range, tab, values }) => change(sub_account_id, sheet_id, (data) => writeSheetRange(data, { range, tab, values })),
  );

  tool(
    "append_rows",
    "Add rows after the last row that has anything in it (from column A, or from column). Good for logging leads or results.",
    { ...subArg, sheet_id: sheetIdArg, tab: tabArg, values: gridArg, column: z.string().regex(/^[A-Za-z]{1,3}$/).optional() },
    async ({ sub_account_id, sheet_id, tab, values, column }) => change(sub_account_id, sheet_id, (data) => appendSheetRows(data, { tab, values, column })),
  );

  tool(
    "clear_range",
    "Clear a range: its contents (default), its formatting, or both (all).",
    { ...subArg, sheet_id: sheetIdArg, range: z.string().max(100), tab: tabArg, what: z.enum(["contents", "formats", "all"]).optional() },
    async ({ sub_account_id, sheet_id, range, tab, what }) => change(sub_account_id, sheet_id, (data) => clearSheetRange(data, { range, tab, what })),
    { destructive: true },
  );

  tool(
    "format_range",
    "Format cells: bold, italic, underline, strikethrough, font size and family, text and fill colours, number format (currency, percent, date…), alignment, wrap and borders.",
    { ...subArg, sheet_id: sheetIdArg, range: z.string().max(100), tab: tabArg, format: formatArg },
    async ({ sub_account_id, sheet_id, range, tab, format }) => change(sub_account_id, sheet_id, (data) => formatSheetRange(data, { range, tab, format })),
  );

  tool(
    "set_sheet_layout",
    "Change a tab's layout: freeze rows and columns, column widths and row heights (pixels), merge or unmerge ranges, hide or show columns and rows, gridlines, and the tab's colour.",
    {
      ...subArg,
      sheet_id: sheetIdArg,
      tab: tabArg,
      frozen_rows: z.number().int().min(0).max(50).optional(),
      frozen_columns: z.number().int().min(0).max(20).optional(),
      column_widths: z.record(z.string().regex(/^[A-Za-z]{1,3}$/), z.number().min(10).max(2000)).optional().describe('Column letter → width, e.g. {"A": 180}'),
      row_heights: z.record(z.string().regex(/^\d{1,6}$/), z.number().min(10).max(1000)).optional().describe('Row number → height, e.g. {"1": 36}'),
      merge: z.array(z.string().max(30)).max(200).optional().describe("Ranges to merge, e.g. A1:D1"),
      unmerge: z.array(z.string().max(30)).max(200).optional(),
      hidden_columns: z.array(z.string().regex(/^[A-Za-z]{1,3}$/)).max(200).optional(),
      shown_columns: z.array(z.string().regex(/^[A-Za-z]{1,3}$/)).max(200).optional(),
      hidden_rows: z.array(z.number().int().min(1)).max(500).optional(),
      shown_rows: z.array(z.number().int().min(1)).max(500).optional(),
      gridlines: z.boolean().optional(),
      tab_color: z.string().max(7).nullable().optional(),
    },
    async ({ sub_account_id, sheet_id, tab, ...l }) =>
      change(sub_account_id, sheet_id, (data) =>
        setSheetLayout(data, {
          tab,
          layout: {
            frozenRows: l.frozen_rows,
            frozenColumns: l.frozen_columns,
            columnWidths: l.column_widths,
            rowHeights: l.row_heights,
            merge: l.merge,
            unmerge: l.unmerge,
            hiddenColumns: l.hidden_columns,
            shownColumns: l.shown_columns,
            hiddenRows: l.hidden_rows,
            shownRows: l.shown_rows,
            gridlines: l.gridlines,
            tabColor: l.tab_color,
          },
        }),
      ),
  );

  tool(
    "sort_range",
    "Sort rows of a range (default: the tab's used range) by one or more columns. has_header keeps the first row in place.",
    {
      ...subArg,
      sheet_id: sheetIdArg,
      tab: tabArg,
      range: z.string().max(100).optional(),
      by: z.array(z.object({ column: z.string().regex(/^[A-Za-z]{1,3}$/), ascending: z.boolean().optional() })).min(1).max(5),
      has_header: z.boolean().optional(),
    },
    async ({ sub_account_id, sheet_id, tab, range, by, has_header }) => change(sub_account_id, sheet_id, (data) => sortSheetRange(data, { tab, range, by, hasHeader: has_header })),
  );

  tool(
    "find_replace_in_sheet",
    "Find text in a sheet's cells (all tabs, or one) and replace it. Formulas are left alone unless in_formulas is true. Returns how many cells changed.",
    {
      ...subArg,
      sheet_id: sheetIdArg,
      find: z.string().min(1).max(1000),
      replace: z.string().max(1000),
      tab: tabArg,
      match_case: z.boolean().optional(),
      whole_cell: z.boolean().optional(),
      in_formulas: z.boolean().optional(),
    },
    async ({ sub_account_id, sheet_id, find, replace, tab, match_case, whole_cell, in_formulas }) =>
      change(sub_account_id, sheet_id, (data) => findReplaceInSheet(data, { find, replace, tab, matchCase: match_case, wholeCell: whole_cell, inFormulas: in_formulas })),
  );

  tool(
    "add_sheet_tab",
    "Add a tab to a sheet (at the end, or at position from 0).",
    { ...subArg, sheet_id: sheetIdArg, name: z.string().max(100).optional(), position: z.number().int().min(0).max(50).optional() },
    async ({ sub_account_id, sheet_id, name, position }) => change(sub_account_id, sheet_id, (data) => addSheetTab(data, { name, index: position })),
  );

  tool(
    "rename_sheet_tab",
    "Rename a tab, and optionally move it to another position (from 0).",
    { ...subArg, sheet_id: sheetIdArg, tab: z.string().max(100), name: z.string().min(1).max(100).optional(), position: z.number().int().min(0).max(50).optional() },
    async ({ sub_account_id, sheet_id, tab, name, position }) =>
      change(sub_account_id, sheet_id, (data) => {
        let r = name ? renameSheetTab(data, { tab, name }) : { data, tab };
        if (position !== undefined) r = moveSheetTab(r.data, { tab: r.tab, index: position });
        return r;
      }),
  );

  tool(
    "delete_sheet_tab",
    "Delete a tab and everything on it. A sheet keeps at least one tab. To be able to undo, save_sheet_version first. Ask the user first.",
    { ...subArg, sheet_id: sheetIdArg, tab: z.string().max(100) },
    async ({ sub_account_id, sheet_id, tab }) => change(sub_account_id, sheet_id, (data) => deleteSheetTab(data, { tab })),
    { destructive: true },
  );

  tool(
    "copy_sheet",
    "Make a copy of a sheet (\"Copy of …\") in the same folder.",
    { ...subArg, sheet_id: sheetIdArg },
    async ({ sub_account_id, sheet_id }) => {
      const a = await account(sub_account_id, "edit");
      const { id } = await ctx.as((tx) => duplicateSheet(tx, a.scope, sheet_id));
      return { created: true, ...(await out(a.scope.subAccountId, id)) };
    },
  );

  tool(
    "delete_sheet",
    "Move a sheet to the bin (it can be restored with restore_sheet). With forever: true, a sheet already in the bin is deleted for good with its history. Ask the user first.",
    { ...subArg, sheet_id: sheetIdArg, forever: z.boolean().optional() },
    async ({ sub_account_id, sheet_id, forever }) => {
      const a = await account(sub_account_id, "delete");
      if (forever) {
        await ctx.as((tx) => deleteSheetForever(tx, a.scope.subAccountId, sheet_id));
        return { deleted: true, id: sheet_id };
      }
      await ctx.as((tx) => setSheetBinned(tx, a.scope, sheet_id, true));
      return { inBin: true, id: sheet_id };
    },
    { destructive: true },
  );

  tool(
    "restore_sheet",
    "Take a sheet out of the bin.",
    { ...subArg, sheet_id: sheetIdArg },
    async ({ sub_account_id, sheet_id }) => {
      const a = await account(sub_account_id, "delete");
      await ctx.as((tx) => setSheetBinned(tx, a.scope, sheet_id, false));
      return out(a.scope.subAccountId, sheet_id);
    },
  );

  tool(
    "list_sheet_versions",
    "A sheet's version history, newest first: a version per 10 minutes of each person's editing, named versions, and the sheet before each restore.",
    { ...subArg, sheet_id: sheetIdArg },
    async ({ sub_account_id, sheet_id }) => {
      const a = await account(sub_account_id, "view");
      const rows = await ctx.as((tx) => listSheetVersions(tx, a.scope.subAccountId, sheet_id));
      return { versions: rows.map((v) => ({ id: v.id, revision: v.revision, title: v.title, label: v.label, tabs: v.tabs, by: v.createdByName, at: iso(v.updatedAt) })) };
    },
    { readOnly: true },
  );

  tool(
    "save_sheet_version",
    "Keep the sheet as it is now as a named version (e.g. \"Before price change\"), so it can be found and restored later.",
    { ...subArg, sheet_id: sheetIdArg, name: z.string().min(1).max(100) },
    async ({ sub_account_id, sheet_id, name }) => {
      const a = await account(sub_account_id, "edit");
      await ctx.as((tx) => nameCurrentSheetVersion(tx, a.scope, sheet_id, name));
      return { saved: true, name };
    },
  );

  tool(
    "restore_sheet_version",
    "Put a sheet back to an earlier version (from list_sheet_versions). The sheet as it is now is kept in the history first.",
    { ...subArg, sheet_id: sheetIdArg, version_id: z.uuid() },
    async ({ sub_account_id, sheet_id, version_id }) => {
      const a = await account(sub_account_id, "edit");
      await ctx.as((tx) => restoreSheetVersion(tx, a.scope, sheet_id, version_id));
      return out(a.scope.subAccountId, sheet_id);
    },
  );

  // ── Comments ──────────────────────────────────────────────────────────────

  const commentIdArg = z.uuid().describe("Comment id from list_sheet_comments (a thread or a reply)");
  const commentOut = (c: SheetCommentItem) => ({
    id: c.id,
    body: c.body,
    by: c.createdByName,
    at: iso(c.createdAt),
    editedAt: c.editedAt ? iso(c.editedAt) : null,
    mentions: c.mentions.map((m) => m.name),
  });
  async function commentsOut(sub: string, sheetId: string, includeResolved = true) {
    const threads = await ctx.as((tx) => listSheetComments(tx, sub, sheetId));
    return {
      sheetId,
      threads: threads
        .filter((t) => includeResolved || !t.resolvedAt)
        .map((t) => ({
          ...commentOut(t),
          tab: t.tab || null,
          tabDeleted: !t.tab,
          cell: t.cell,
          resolved: !!t.resolvedAt,
          resolvedBy: t.resolvedByName,
          replies: t.replies.map(commentOut),
        })),
      url: url(sub, sheetId),
    };
  }
  async function threadOf(sub: string, commentId: string) {
    const found = await ctx.as((tx) => sheetOfComment(tx, sub, commentId));
    if (!found) throw new UserFacingError("No sheet comment with that id in this client account.");
    return found;
  }

  tool(
    "list_sheet_comments",
    "A sheet's comments, Google Sheets style: threads on a cell (tab and cell, e.g. Sales!B3), each with its replies, @mentions and whether it's resolved. Oldest first.",
    { ...subArg, sheet_id: sheetIdArg, include_resolved: z.boolean().optional().describe("Also list resolved threads (default true)") },
    async ({ sub_account_id, sheet_id, include_resolved }) => {
      const a = await account(sub_account_id, "view");
      return commentsOut(a.scope.subAccountId, sheet_id, include_resolved ?? true);
    },
    { readOnly: true },
  );

  tool(
    "add_sheet_comment",
    "Comment on a cell of a sheet (it shows as a marker on the cell for everyone). Write \"@Full Name\" to mention someone who works in the account (they're alerted in the app and by email). Anyone who can read the sheet can comment, unless it's in the bin.",
    {
      ...subArg,
      sheet_id: sheetIdArg,
      cell: z.string().min(2).max(120).describe("The cell, like B3 or 'Tab name'!B3 (a range uses its first cell)"),
      tab: tabArg,
      body: z.string().min(1).max(10_000),
    },
    async ({ sub_account_id, sheet_id, cell, tab, body }) => {
      const a = await account(sub_account_id, "view");
      const sub = a.scope.subAccountId;
      const made = await ctx.as((tx) => addSheetComment(tx, a.scope, sheet_id, { body, tab: tab ?? null, cell }));
      const thread = (await commentsOut(sub, sheet_id)).threads.find((t) => t.id === made.id);
      return { added: true, ...thread };
    },
  );

  tool(
    "reply_sheet_comment",
    "Reply in a sheet comment thread (comment_id: the thread or any reply in it). A reply reopens a resolved thread. \"@Full Name\" mentions someone.",
    { ...subArg, comment_id: commentIdArg, body: z.string().min(1).max(10_000) },
    async ({ sub_account_id, comment_id, body }) => {
      const a = await account(sub_account_id, "view");
      const sub = a.scope.subAccountId;
      const { sheetId, threadId } = await threadOf(sub, comment_id);
      const made = await ctx.as((tx) => addSheetComment(tx, a.scope, sheetId, { body, parentId: threadId }));
      return { replied: true, id: made.id, thread: (await commentsOut(sub, sheetId)).threads.find((t) => t.id === threadId) };
    },
  );

  tool(
    "edit_sheet_comment",
    "Change the text of one of your own sheet comments or replies.",
    { ...subArg, comment_id: commentIdArg, body: z.string().min(1).max(10_000) },
    async ({ sub_account_id, comment_id, body }) => {
      const a = await account(sub_account_id, "view");
      const sub = a.scope.subAccountId;
      const { sheetId, threadId } = await threadOf(sub, comment_id);
      await ctx.as((tx) => editSheetComment(tx, a.scope, comment_id, body));
      return { edited: true, thread: (await commentsOut(sub, sheetId)).threads.find((t) => t.id === threadId) };
    },
  );

  tool(
    "resolve_sheet_comment",
    "Resolve a sheet comment thread (its marker leaves the cell), or reopen it with resolved: false. comment_id: the thread or any reply in it.",
    { ...subArg, comment_id: commentIdArg, resolved: z.boolean().optional().describe("false reopens (default true)") },
    async ({ sub_account_id, comment_id, resolved }) => {
      const a = await account(sub_account_id, "view");
      const sub = a.scope.subAccountId;
      const { sheetId, threadId } = await threadOf(sub, comment_id);
      await ctx.as((tx) => setSheetCommentResolved(tx, sub, threadId, resolved ?? true));
      return { resolved: resolved ?? true, thread: (await commentsOut(sub, sheetId)).threads.find((t) => t.id === threadId) };
    },
  );

  tool(
    "delete_sheet_comment",
    "Delete a sheet comment: a thread goes with its replies; a reply goes alone. Your own comments, or anyone's if you can delete docs and sheets. Ask the user first.",
    { ...subArg, comment_id: commentIdArg },
    async ({ sub_account_id, comment_id }) => {
      const a = await account(sub_account_id, "view");
      const res = await ctx.as((tx) => deleteSheetComment(tx, a.scope.subAccountId, comment_id));
      return { deleted: true, id: comment_id, threadDeleted: res.threadDeleted, sheetId: res.sheetId };
    },
    { destructive: true },
  );
}
