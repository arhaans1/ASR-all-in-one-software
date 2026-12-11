---
title: Sheets
summary: Spreadsheets inside the account, Google Sheets style, with tabs, formulas, formatting, sort and filter, find and replace, Excel and CSV import and download, autosave that merges other people's changes, version history and an Archived list for deleted sheets.
area: docs
position: 285
---

Sheets is a spreadsheet editor inside the client account, like Google Sheets. Keep lead lists, budgets, content
calendars, price lists or reports, import or paste data from Excel or Google Sheets, download sheets as Excel or CSV,
and let AI apps connected to the account read and update cells.

Sheets live in the account's [Library](/help/library), in folders next to your other files. Open **Library** in the left
menu, go to a folder and click **New file** → **Sheet** to start one. **Search the Library** finds sheets by their
title or the text in cells, in any folder. (Old links to the Sheets list open the Library; links to a sheet still open
the sheet.)

## Who can use it

Sheets uses the same permissions as [Docs](/help/docs). The **Docs** module must be on the account's plan.

| Permission | What it allows | Who has it |
| --- | --- | --- |
| Open docs and sheets (`docs.view`) | Open sheets and see version history | Every agency role, account owners and admins, and team members given Docs |
| Write and edit docs and sheets (`docs.edit`) | Create, edit, copy, name and restore versions | Same as above |
| Delete docs and sheets (`docs.delete`, sensitive) | Delete sheets (they move to Archived), restore them, delete forever | Agency owners, admins and managers, account owners and admins; others only if given it |

People who can only view see the sheet marked **View only**: they can select, copy and scroll, but not change it.

## Create a sheet

1. In the [Library](/help/library), open a folder, click **New file** and choose **Sheet**: the sheet is made in that
   folder and opens.
2. Type a **Title** at the top (it starts as "Untitled sheet").
3. Click a cell and type, or paste a table from Excel, Google Sheets or a web page. Values, formulas and most
   formatting come with it.

To start from an existing sheet, open it and click **Make a copy**.

## Import Excel, CSV or Google Sheets

1. In a Library folder, click **New file** → **Import a spreadsheet…**. The sheet goes into that folder.
2. Choose an **Excel or CSV file (.xlsx, .csv)** (up to 10 MB), or paste a **Google Sheets link**. The Google sheet
   must be shared as "Anyone with the link". If Google Drive is set up for your agency, you can also click **Pick a
   Google Sheet from Drive** (any sharing; you sign in to Google).
3. Click **Import**. The new sheet opens, named after the file.

What comes in: every tab, values, formulas (they keep working), number, currency, date and percent formats, bold,
italic and colours, borders, alignment, wrap, merged cells, column widths and row heights, hidden rows and columns,
frozen rows and columns, tab colours and links. Charts and images don't come in (a note at the top says so).

In a CSV file, numbers become numbers, but numbers that start with 0 (like PIN codes or 007) and very long numbers stay
as text, so nothing is lost.

## Download as Excel or CSV

Open a sheet, click **Download** at the top right, then:

- **Excel (.xlsx)**: every tab, with formulas and formatting.
- **CSV (this tab)**: the tab you have open, as the cells show (with number formats). Text that starts with `=`, `+`,
  `-` or `@` gets a `'` in front so spreadsheet apps don't run it as a formula.

Unsaved changes are saved first, so the file has what you see.

## What you can do

- **Tabs**: add, rename, colour, hide, reorder and delete tabs from the bar at the bottom.
- **Formulas**: type `=` to start one, for example `=SUM(B2:B20)`, `=AVERAGE(C:C)`, `=IF(D2>1000,"Big","Small")`,
  `=VLOOKUP(A2,Prices!A:B,2,FALSE)` or `=TODAY()`. Hundreds of common functions work, and formulas can use other tabs.
- **Formatting**: number, currency, date and percent formats, bold, italic, underline, strikethrough, font and size,
  text and fill colours, borders, alignment, wrap text, and conditional formatting.
- **Merge cells**, **freeze** rows and columns, and **resize** columns and rows by dragging their edges.
- **Sort and filter**: sort a range by a column, or turn on a filter to show only the rows you want.
- **Find and replace** (Ctrl+F; switch to replace in the panel).
- **Data validation** (drop-down lists and rules for what a cell may hold) and **links** in cells.
- **Undo** and **Redo** (Ctrl+Z and Ctrl+Y).

## Comments

Anyone who can open a sheet can comment on it, even with view only.

1. Right-click a cell and choose **Add Comment** (or select the cell and click the comment button in the toolbar).
2. Type your comment and click **Comment**. Type **@** and a name to mention someone in the account: they get an alert
   in the app and by email, with a link to the sheet.
3. Cells with comments show a small marker in the corner. Hover or click the cell to read the thread and reply.
4. Click **Mark as resolved** when it's done; it moves to resolved comments. Replying reopens it.
5. Use **More** on your own comment to **Edit** it or **Delete This Comment**. People who can delete docs and sheets
   can delete anyone's comment. Deleting the first comment deletes the whole thread.
6. **Comment Management** (in the toolbar or the right-click menu) lists every comment, with filters for this tab or
   all tabs, resolved or not, and comments that concern you.

Comments stay on their cell when rows or columns are added or removed above them. Other people's new comments show up
on your screen within a few seconds. Comments aren't part of the sheet's version history, and an archived sheet can't
get new comments.

## Autosave and editing together

Sheets save on their own a moment after you stop, and at least every 10 seconds while you work. Press **Ctrl+S**
(Cmd+S on Mac) to save at once. If you try to leave with **Unsaved changes**, you are asked first.

When someone else changes the sheet while you have it open:

- If you have nothing unsaved, their changes appear on your screen within about 10 seconds.
- If you were editing too, their changes are merged into yours cell by cell when you save, and you see a note such as
  "Asha changed this sheet while you were editing. Their changes are merged in." If you both changed the same cell,
  yours is kept and the note says how many such cells there were.

You don't see other people's cursors as they type.

## Version history

1. Open a sheet and click **Version history**.
2. A version is kept for every 10 minutes of each person's editing (the newest 100 are kept).
3. To mark the sheet as it is now, type a **Version name** and click **Save named version**.
4. Click a version to preview its values (each tab), then **Restore this version**. The sheet as it is now is kept in
   the history first.

## Deleting and Archived

- On a sheet, click **Delete** (needs "Delete docs and sheets"). It moves to **Archived** in the Library (top right), and you're taken
  back to its folder. In the Library, a sheet's menu has **Delete** too; it asks first.
- An archived sheet is read-only ("This sheet is archived (deleted). Restore it to edit it again.").
- From its menu under **Archived**, **Restore** brings it back. **Delete forever** removes the sheet, its version
  history. This can't be undone, and only archived sheets can be deleted forever.

## Limits

A sheet can have up to 50 tabs, 100,000 rows and 1,000 columns per tab, and 1,000,000 filled cells, and up to 10 MB
in all. A cell holds up to 50,000 characters. Split very large data into several sheets.

## Use it from AI apps (MCP)

An AI app connected with the [MCP connector](/help/mcp-connector) can work with sheets. Ranges use A1 notation, such as
`A1:D20` or `'Leads'!B2`.

- `list_sheets` and `get_sheet`: sheets, their tabs and used ranges.
- `create_sheet`: a new sheet, with tab names and starting rows, optionally in a Library folder.
- `import_sheet`: a new sheet from an Excel or CSV file (a link, such as a Google Sheets link, the file itself, or CSV
  text). `export_sheet`: the sheet as an Excel file or one tab as CSV.
- `read_range`: values, what cells show, and formulas.
- `write_range` and `append_rows`: write values and formulas, or add rows at the end (for example, new leads).
- `clear_range`, `format_range`, `set_sheet_layout` (freeze, widths, merge, hide), `sort_range`,
  `find_replace_in_sheet`.
- `add_sheet_tab`, `rename_sheet_tab`, `delete_sheet_tab`, `update_sheet` (rename or move), `copy_sheet`.
- `delete_sheet` and `restore_sheet`, and `list_sheet_versions`, `save_sheet_version`, `restore_sheet_version`.
- `list_sheet_comments`, `add_sheet_comment` (on a cell such as `'Leads'!B3`), `reply_sheet_comment`,
  `edit_sheet_comment`, `resolve_sheet_comment` and `delete_sheet_comment`.

Changes from AI apps go through the same saving rules, so they are merged with anyone editing at the same time. The
same permissions apply as in the app.

## Troubleshooting

- **"Not saved yet. Retrying…"** Your changes are kept in the editor and saved when the connection is back.
- **"You can view this sheet but not edit it."** You need "Write and edit docs and sheets".
- **"Couldn't save the comment. Check your connection."** Your comment wasn't saved; copy it and try again.
- **"This spreadsheet is too big to save (over 10 MB). Split it into smaller sheets."** Move some tabs into another
  sheet.
- **"The spreadsheet couldn't load. Reload the page to try again."** Reload the page; if it keeps happening, try
  another browser.
- **"Only people who can delete docs and sheets can delete or restore them."** Ask an account admin.
- **"Delete the sheet first (it moves to Archived), then delete it forever."** Only archived sheets can be deleted forever.
- **"That's an old Excel file (.xls)."** Open it in Excel or Google Sheets, save it as .xlsx, and import that.
- **"That Excel file couldn't be read. Is it damaged, or protected with a password?"** Remove the password in Excel
  (File, Info, Protect Workbook) and save it again.
- **Google Sheets link doesn't import.** Share the sheet as "Anyone with the link" (Viewer is enough), or download it
  as Excel from Google Sheets (File, Download, Microsoft Excel) and import the file.
