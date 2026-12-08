# Sheets

Native spreadsheets, Google Sheets style, built the same way as Docs (docs/DOCS.md): write in the app, import CSV or
Excel files, or have an AI app read and write ranges over MCP. A sheet is also a file item of the Library: "New file →
Sheet" in a Library folder makes one there.

## Engine

[Univer](https://github.com/dream-num/univer), Apache-2.0, only its open-source packages (`@univerjs/preset-sheets-core`,
`-sort`, `-filter`, `-find-replace`, `-thread-comment`, `-conditional-formatting`, `-data-validation`, `-hyper-link`).
The paid presets (`@univerjs/preset-sheets-advanced`: Excel import / export and print; `-collaboration`) have no open
licence and are not used. Handsontable and other commercially licensed grids are not used.

- **Browser:** the Univer editor (canvas grid, formula bar, toolbar), loaded only on the sheet page (client-only, code
  split). Multiple tabs, ~450 formula functions, number / currency / date / percent formats, bold, italic, colours,
  borders, alignment, wrap, merge, freeze rows and columns, resize, sort, filter, find and replace, undo / redo, paste
  from Excel and Google Sheets (HTML clipboard), comments.
- **Server:** the same engine runs headless in Node (`@univerjs/core`, `engine-formula`, `sheets`, `sheets-formula`,
  `sheets-numfmt`; no UI), for the MCP: open the stored workbook, apply the change through Univer's own API, recalculate
  formulas, save. So the MCP and the editor agree on formulas and formats, and formula results read through the MCP are
  real values. About 100 ms per change.
- **Excel (.xlsx) and CSV** import and export are ours (`@asr/core` `sheet-xlsx.ts`, ExcelJS, MIT): values, formulas
  (with their last results), number formats, fonts, fills, borders, alignment, wrap, merges, frozen panes, column widths
  and row heights, tab names and colours.

Pinned to a Univer version older than 7 days (the workspace's `minimumReleaseAge`); all `@univerjs/*` packages on the
same version.

## Who can do what

The same keys as Docs (one module, like a drive of documents and spreadsheets): `docs.view` opens and reads sheets,
`docs.edit` creates and edits them, `docs.delete` (sensitive) bins, restores and deletes for good. The `docs` feature
gates both. People with view only get the grid read-only (selecting, copying, filtering their own view; no saving).

## Data

- `sheets`: one row per spreadsheet, scoped like `docs` (`agency_id`, `sub_account_id`, composite foreign key, RLS on
  the `docs.*` keys, `audit`, `set_updated_at`). `data` is the Univer workbook snapshot (JSON: tabs in order, each tab's
  sparse `cellData` with values, formulas and style ids, merges, frozen panes, row and column sizes, plus shared
  `styles` and plugin `resources` such as filters, conditional formats and data validation). It is checked and cleaned
  before every save (`@asr/core` `sheet-format.ts`): known keys only, at most 50 tabs, 1,000,000 cells, 100,000 rows ×
  1,000 columns per tab, strings up to 50,000 characters, formulas up to 8,000, and 10 MB in all; plain JSON values
  only, and links (in rich text and the hyperlink plugin) only to `https`, `http`, `mailto` or a place in the sheet. `text` is a plain-text summary (tab names and the first cells) for search
  and previews. `revision` goes up on every save; `updated_by` / `edited_at` are set by the database
  (`app.sheets_before_write`), like docs.
- `folder_id` / `library_folder`: where it sits in the Library (same as docs).
- `sheet_versions`: snapshots, same rules as `doc_versions` (one per 10 minutes of editing per person, named
  versions, "Before restore", imports; newest 100 kept).
- `sheet_comments` (comments PR): threads on a cell (`tab_id` + `cell` such as `B4`), replies, mentions, resolve,
  same rules and alerts as doc comments. Kept outside the workbook, so people with view only can comment.

## Editing and saving (conflict-safe)

- **Autosave**: 1.5 s after the last change, at least every 10 s while editing, Ctrl/Cmd+S saves now, and leaving with
  unsaved changes asks first. Each save sends the revision it started from. The workbook travels gzipped (requests
  and responses on Vercel stop at 4.5 MB; sheets compress about tenfold), and a save that changes nothing is skipped.
- **Someone else saved in between**: the save is refused; the editor fetches their version and merges cell by cell
  (`mergeSheetSnapshots(base, mine, theirs)` in `@asr/core`): cells, styles, sizes, merges and tabs that only one side
  changed are kept from that side; a cell both changed takes mine, and the editor says how many such cells it
  overwrote. The merged workbook is loaded into the grid and saved on their revision. Nobody's work is lost silently.
- **Others' changes while open**: the editor checks for a newer revision every 10 s (and on focus); with no unsaved
  changes of its own, it loads it in place (the open tab kept), otherwise it merges as above on the next save.
- **MCP changes** go through the same check: the change runs on the sheet as saved, and if someone saved meanwhile it
  runs again once on the newer sheet.
- Real-time co-editing (seeing others type) is not in v1: Univer's collaboration server is a paid product.

## Pages

Docs and Sheets share the Docs module and its menu item: a "Docs | Sheets" switch sits at the top of both lists.

- `/s/<id>/sheets`: list, search, bin, "New sheet" ("Import" CSV or Excel in the import PR).
- `/s/<id>/sheets/<sheetId>`: the editor (title, save status, "Make a copy", history; "Download" in the import PR).
- `/s/<id>/sheets/<sheetId>/history`: versions (a values preview of each tab, name, restore).
- Library: "New file" next to "New folder" → **Document** or **Sheet** creates it in that folder and opens it; docs and
  sheets list in their folder with the folder's files (rename, move, delete, share and open like any item).

## MCP tools

Same access as the app (the person's RLS); `requireModuleAccess(a, "docs")` plus the `docs.*` keys. Ranges are A1
notation, optionally with a tab (`Sheet1!A1:D20`, `'My tab'!B2`).

| Tool | What it does |
|---|---|
| `list_sheets` | Sheets, newest change first, with a preview of their cells; `query` (title and cell text), `in_bin`, `folder_id`, `limit`. |
| `get_sheet` | Title, revision, source, folder, and its tabs (name, used range, size, frozen rows / columns, hidden). |
| `create_sheet` | New sheet with a `title`, optional `tabs` (names), starting `values` for the first tab (rows from A1; formulas start with `=`), `folder_id`, `library_folder`. |
| `update_sheet` | Rename (`title`) or move (`folder_id`, `library_folder`; null takes it out). |
| `read_range` | `values` (numbers stay numbers, formulas give their result), `display` (as shown, with number formats) and `formulas` of a `range` (default: the tab's used range), up to `max_cells` (5,000 by default). |
| `write_range` | Rows of values or formulas from the top-left cell of `range`; the tab grows to fit; numeric strings become numbers. |
| `append_rows` | Rows after the last used row of a tab (from column A or `column`). |
| `clear_range` | `what`: `contents` (default), `formats` or `all`. |
| `format_range` | `format`: bold, italic, underline, strikethrough, font size and family, text and fill colours (hex), `numberFormat` (`plain`, `number`, `integer`, `currency` (₹), `currency_usd`, `percent`, `date`, `datetime`, `time`, `text`, or a pattern), horizontal / vertical alignment, wrap, `borders` (sides, style, colour). |
| `set_sheet_layout` | Frozen rows / columns, column widths, row heights, `merge` / `unmerge` ranges, hidden / shown columns and rows, gridlines, tab colour. |
| `sort_range` | By one or more columns (`by`: column letter, ascending), `has_header`. Formulas move with their rows. |
| `find_replace_in_sheet` | Text in one tab or all; `match_case`, `whole_cell`, `in_formulas`. Returns the number of cells changed. |
| `add_sheet_tab`, `rename_sheet_tab`, `delete_sheet_tab` | Tabs (`position` from 0 to place or move one). |
| `copy_sheet` | "Copy of …" in the same folder. |
| `delete_sheet`, `restore_sheet` | Bin (`forever` for good), restore. |
| `list_sheet_versions`, `save_sheet_version`, `restore_sheet_version` | History. |
| `import_sheet`, `export_sheet` | CSV or Excel in, `xlsx` / `csv` out (import PR). |
| `list_sheet_comments`, `add_sheet_comment`, … | Comments (comments PR). |

Each change returns the new `revision` and what it touched (`range`, `tab`, `cells`).

Docs gets `folder_id` on `create_doc` already; the Library PR makes it a real Library folder (checked) for both.

## PRs

1. **Engine and editor:** this plan, migrations `0840_sheets` and `0841_sheets_fns`, `sheet-format.ts` (checks),
   `sheet-engine.ts` (headless Univer), `sheets.ts` (create, read, save with revision, versions, bin), the merge, the
   editor and pages, MCP tools (create, read, write, append, clear, tabs, format, layout, sort, find and replace, bin,
   versions), the help article, and RLS, core, MCP and e2e tests.
2. **Import and export:** CSV and Excel both ways (`sheet-xlsx.ts`), the "Import" and "Download" buttons,
   `import_sheet` / `export_sheet`.
3. **Comments:** `sheet_comments` (`0842` / `0843`), Univer's comment panel backed by it, mentions and alerts, MCP.
4. **Library "New file":** after S3's Library performance PRs merge (rebased on them): the menu, docs and sheets in
   Library folders, `folder_id` checked against `media_folders`, and the MCP "create in folder" for docs and sheets.

Each PR lists its migrations in its body for the PM to apply.
