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
  and row heights, tab names and colours. See "Import and export".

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
- `folder_id` / `library_folder`: where it sits in the Library (same as docs: `sheets_folder_fk`; see "In the
  Library").
- `sheet_versions`: snapshots, same rules as `doc_versions` (one per 10 minutes of editing per person, named
  versions, "Before restore", imports; newest 100 kept).
- `sheet_comments`: threads on a cell (`tab_id` + `cell` such as `B4`), replies, mentions, resolve, same rules and
  alerts as doc comments. Kept outside the workbook, so people with view only can comment (see "Comments").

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

## Comments

Google Sheets style: right-click a cell → **Add Comment** (or the comment button in the toolbar), replies, `@Name`
mentions, **Mark as resolved** / unresolved, edit and delete; **Comment Management** lists every thread with filters.
The UI is Univer's thread-comment plugin (`@univerjs/preset-sheets-thread-comment`, Apache-2.0); the data is ours.

- **Storage**: `sheet_comments` (`0842_sheet_comments`), never the workbook. `cleanWorkbook` drops Univer's
  `SHEET_UNIVER_THREAD_COMMENT_PLUGIN` resource on every save (and MCP change), so comments can't be smuggled in or lost
  by a workbook save, and people who can only view can still comment. A root has `tab_id` + `cell` (`B4`); a reply has
  `parent_id` and neither. Bodies are plain text up to 10,000 characters.
- **Rules** (`0843_sheet_comments_fns`, `app.sheet_comments_before_write`): anyone with `docs.view` reads and comments
  (not on a sheet in the bin); only the writer edits a body; anyone who can view resolves and reopens (the database
  sets `resolved_at` / `resolved_by`; a reply reopens); only `docs.edit` moves a thread to another cell; your own
  comments, or anyone's with `docs.delete`, can be deleted (a thread goes with its replies).
- **Editor**: the page loads the threads (`listSheetComments`, threads on deleted tabs left out) and the editor puts
  them into the workbook's comment resource when it opens Univer (`withSheetComments`). Univer's comment data source
  (`IThreadCommentDataSourceService`) is pointed at server actions: add, edit, resolve and delete each go to the
  database right away; the comment UI is allowed for everyone who can comment (`IThreadCommentAuthzService`), even on
  a read-only grid. Comment mutations don't mark the sheet as changed.
- **Moving with the cells**: Univer moves comment markers when rows or columns are inserted or deleted. The editor
  reads where each thread is now (`sheetCommentPlaces`) with every data save and sends it as `commentPlaces`;
  `moveSheetComments` updates the ones that moved, in the same transaction (editors only).
- **Others' comments**: the 10-second revision check also returns a comments stamp (count and last change). When it
  differs and you have nothing unsaved and haven't touched the grid for 5 seconds, the editor fetches the threads and
  reloads them in place.
- **Mentions and alerts**: `@Full Name` of someone in the account (the same candidates as docs). `app.notify_sheet_comment`
  sends the doc alert kinds (`doc_mention`, `doc_comment`): mentioned people, else the sheet's creator for a new thread,
  else the others in the thread; the link opens the sheet.

## Import and export

`@asr/core` `sheet-xlsx.ts`. Files up to 10 MB (`SHEET_FILE_MAX_BYTES`; in the app, Vercel's 4.5 MB request limit
applies first).

- **Excel in** (`xlsxToWorkbook`): the zip is checked first (it must have `xl/workbook.xml` and unpack to under 150 MB:
  zip bombs), then read with ExcelJS (data validation, conditional formatting and `extLst` are skipped). Kept: values,
  formulas (shared formulas translated per cell) with their stored results, dates (as Excel serial numbers with their
  format, `dd/mm/yyyy` if none), errors as text, rich text as plain text, links (only https, http and mailto; as the
  editor's own rich-text link), number formats, bold / italic / underline / strike, font size and family (Calibri 11 is
  the default and left out), font and fill colours (explicit ARGB; theme colours aren't resolved), borders, horizontal
  and vertical alignment, wrap, rotation, merges, column widths (characters × 7 + 5 px), row heights (pt × 4/3 px),
  hidden rows and columns, frozen panes, tab colours and hidden tabs. Images and charts aren't (a warning says so). Old
  `.xls` files are refused with a hint to save as `.xlsx`. Formulas without a stored result are calculated on import.
- **CSV in** (`csvToWorkbook`): our RFC 4180 parser (quotes, CRLF / LF, BOM; comma, semicolon or tab, guessed from the
  first line). Numbers become numbers, except ones with leading zeros (PIN codes) and over 15 digits (ids); `TRUE` /
  `FALSE` become booleans; `=…` becomes a formula (calculated on import); everything else is text. One tab, named after
  the file.
- **Google Sheets:** a link shared as "Anyone with the link" is fetched as its Excel export
  (`/spreadsheets/d/<id>/export?format=xlsx`) through the checked downloader (`downloadPublicFile`: public https only,
  redirects checked); with Google Drive set up, the Import dialog's Drive picker sends a Google Sheet as its Excel
  export (or a CSV file as is) with the person's own Google sign-in.
- **Excel out** (`workbookToXlsx`): every tab, the same things back out; tab names follow Excel's rules (31 characters,
  none of `[]:*?/\`, unique).
- **CSV out** (`workbookToCsv`): one tab (`?tab=`, else the first visible tab) as the cells show (number formats
  applied), CRLF, with a BOM for Excel. Text cells starting with `=`, `+`, `-`, `@`, tab or CR get a leading `'` (CSV
  injection).
- Imports are new sheets (`source` `xlsx` or `csv`) with an "Imported" version. The editor's **Download** saves any
  unsaved changes first, then fetches `/s/<id>/sheets/<sheetId>/export?format=xlsx|csv[&tab=<id>]` (anyone who can open
  the sheet).

## Pages

Docs and Sheets share the Docs module and its menu item: a "Docs | Sheets" switch sits at the top of both lists.

- `/s/<id>/sheets`: list, search, bin, "New sheet", "Import" (Excel or CSV file, Google Sheets link, or Drive).
- `/s/<id>/sheets/<sheetId>`: the editor (title, save status, "Download" as Excel or CSV, "Make a copy", history).
- `/s/<id>/sheets/<sheetId>/export?format=xlsx|csv`: the download.
- `/s/<id>/sheets/<sheetId>/history`: versions (a values preview of each tab, name, restore).
- Library: "New file" next to "New folder" → **Document** or **Sheet** creates it in that folder and opens it; docs and
  sheets list in their folder with the folder's files (rename, move, delete, share and open like any item).

## In the Library

Docs and sheets are files of the Library (docs/ONBOARDING-REVAMP.md §4), next to uploads, in the folder their
`folder_id` names (null: Unfiled).

- **New file**: next to "New folder" in every folder (and Unfiled), for people with `docs.edit`: **Document** or
  **Sheet** makes a blank one in that folder (`createNativeAction`, `apps/web/src/app/library-native-actions.ts`) and
  opens its editor; **Import a document…** / **Import a spreadsheet…** open the Word / Google Docs and Excel / CSV /
  Google Sheets import, and the result lands in that folder (the forms' `folderId`, also for Drive picks).
- **One place**: the left menu has no Docs item for people who have the Library (`canUseLibrary`), and the old lists
  redirect there: `/s/<id>/docs` and `/sheets` → `/s/<id>/media` (`?q=` kept, `?bin=1` → `?archived=1`;
  `libraryListRedirect`), otherwise opened at the top-level **Docs and sheets** folder, else the newest live doc's (or
  sheet's) folder, else the first tab (`docsLandingFolder`, read as the person). The lists stay only for someone with Docs but no Library. Each doc's and sheet's own address
  (`/docs/<id>`, `/sheets/<id>`, history, export) is unchanged, so old links to them keep working. The Dashboard's
  unused "docs" tab key is gone.
- **Search**: the box in the Library's top bar (`?q=`) looks in every folder: file names (`searchLibraryFiles`, live
  files, up to 100: each word on its own, with `-`, `_` and `.` read as spaces, also matching tags and MIME type) and docs' and sheets' titles and text (`listLibraryNatives` with `query` and no folder), through
  `/api/library/<id>/search` as the person. Items in folders hidden from the client are left out for them, as in the
  tree.
- **Listing**: `listLibraryNatives(tx, sub, { folderId, archived })` (`@asr/core` `library-natives.ts`) reads the folder's
  docs and sheets as the person, so people without Docs see none. They come with the first page of a folder's files
  (the Library page and `/api/library/<id>/files`); Archived shows binned ones of the whole account. `countUnfiled`
  counts unfiled docs and sheets too.
- **Each item**: Open, Copy link, Download (Word / Excel), Rename, Move, Delete (to the bin, shown under Archived);
  under Archived, Restore and Delete forever (`docs.delete`; a doc's kept Word file and images go too). The editor's
  back link returns to the item's folder (Archived when binned).
- **Database** (migration 0876): `docs_folder_fk` / `sheets_folder_fk` on `(folder_id, sub_account_id)` →
  `media_folders(id, sub_account_id)`, `ON DELETE SET NULL (folder_id)`, so a doc can only sit in a folder of its own
  account. `app.media_folder_before_delete` refuses a folder that still holds live docs or sheets ("empty the folder
  first"); binned ones fall back to no folder. The migration moved existing docs and sheets with no folder into a new
  top-level folder per account, **Docs and sheets** (a doc's old `library_folder` key went to that fixed folder when it
  existed). Moving isn't an edit: `updated_at` stayed as it was.
- **MCP**: `list_library` with a path returns `docsAndSheets` (type, id, title, folder, url) beside `files`,
  `archived: true` lists binned ones, and `search` finds files, docs and sheets in every folder (the search box);
  `import_docx` / `import_sheet` take `folder_id` like the import menu; make one in a folder with `create_doc` / `create_sheet` and `folder_id` (ids from
  `list_library`); move with `update_doc` / `update_sheet` `folder_id` (null: Unfiled). A folder of another account is
  refused ("That Library folder doesn't exist in this client account.").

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
| `import_sheet` | A new sheet from an Excel or CSV file: `url` (Google Sheets link, Drive / Dropbox share link, public https), `base64`, or `csv` text; `file_name`, `title`, `folder_id`, `library_folder`. Returns `warnings` for what didn't come in. |
| `export_sheet` | `format` `xlsx` (every tab) or `csv` (one `tab`): base64, file name, type and an app download link; CSV also as text (up to 200,000 characters). Files over 8 MB: the download link only. |
| `list_sheet_comments` | Threads (tab, cell, body, author, time, mentions, resolved, replies); `include_resolved`. |
| `add_sheet_comment` | A thread on a `cell` (`B3`, `'Tab'!B3`; a range uses its first cell; `tab` optional) with `body`; `@Full Name` mentions. |
| `reply_sheet_comment`, `edit_sheet_comment` | Reply in a thread (reopens it); change your own comment. `comment_id`: the thread or any reply. |
| `resolve_sheet_comment` | Resolve, or reopen with `resolved: false`. |
| `delete_sheet_comment` | A thread with its replies, or one reply (your own, or anyone's with `docs.delete`). |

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
