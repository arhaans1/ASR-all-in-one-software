---
title: Sheets
summary: Spreadsheets inside the account, Google Sheets style, with tabs, formulas, formatting, sort and filter, find and replace, autosave that merges other people's changes, version history and a bin.
area: docs
position: 285
---

Sheets is a spreadsheet editor inside the client account, like Google Sheets. Keep lead lists, budgets, content
calendars, price lists or reports, paste data from Excel or Google Sheets, and let AI apps connected to the account
read and update cells.

Open it from **Docs** in the left menu of a client account, then switch to **Sheets** at the top. The list shows
**All sheets** with their **Title**, number of **Tabs** and **Last edited** time, a **Search sheets** box (it searches
titles and the text in cells), and the **Bin**.

## Who can use it

Sheets uses the same permissions as [Docs](/help/docs). The **Docs** module must be on the account's plan.

| Permission | What it allows | Who has it |
| --- | --- | --- |
| Open docs and sheets (`docs.view`) | Open sheets and see version history | Every agency role, account owners and admins, and team members given Docs |
| Write and edit docs and sheets (`docs.edit`) | Create, edit, copy, name and restore versions | Same as above |
| Delete docs and sheets (`docs.delete`, sensitive) | Move sheets to the bin, restore them, delete forever | Agency owners, admins and managers, account owners and admins; others only if given it |

People who can only view see the sheet marked **View only**: they can select, copy and scroll, but not change it.

## Create a sheet

1. Go to **Docs**, switch to **Sheets** and click **New sheet**.
2. Type a **Title** at the top (it starts as "Untitled spreadsheet").
3. Click a cell and type, or paste a table from Excel, Google Sheets or a web page. Values, formulas and most
   formatting come with it.

To start from an existing sheet, open it and click **Make a copy**.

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

## Bin and deleting

- On a sheet, **Move to bin** (needs "Delete docs and sheets"). "You can restore it from the bin."
- Open **Bin** on the Sheets list to see binned sheets. A binned sheet is read-only ("This sheet is in the bin. Restore
  it to edit it again.").
- **Restore** brings it back. **Delete forever** removes the sheet and its version history. This can't be undone, and
  the sheet must be in the bin first.

## Limits

A sheet can have up to 50 tabs, 100,000 rows and 1,000 columns per tab, and 1,000,000 filled cells, and up to 10 MB
in all. A cell holds up to 50,000 characters. Split very large data into several sheets.

## Use it from AI apps (MCP)

An AI app connected with the [MCP connector](/help/mcp-connector) can work with sheets. Ranges use A1 notation, such as
`A1:D20` or `'Leads'!B2`.

- `list_sheets` and `get_sheet`: sheets, their tabs and used ranges.
- `create_sheet`: a new sheet, with tab names and starting rows, optionally in a Library folder.
- `read_range`: values, what cells show, and formulas.
- `write_range` and `append_rows`: write values and formulas, or add rows at the end (for example, new leads).
- `clear_range`, `format_range`, `set_sheet_layout` (freeze, widths, merge, hide), `sort_range`,
  `find_replace_in_sheet`.
- `add_sheet_tab`, `rename_sheet_tab`, `delete_sheet_tab`, `update_sheet` (rename or move), `copy_sheet`.
- `delete_sheet` and `restore_sheet`, and `list_sheet_versions`, `save_sheet_version`, `restore_sheet_version`.

Changes from AI apps go through the same saving rules, so they are merged with anyone editing at the same time. The
same permissions apply as in the app.

## Troubleshooting

- **"Not saved yet. Retrying…"** Your changes are kept in the editor and saved when the connection is back.
- **"You can view this sheet but not edit it."** You need "Write and edit docs and sheets".
- **"This spreadsheet is too big to save (over 10 MB). Split it into smaller sheets."** Move some tabs into another
  sheet.
- **"The spreadsheet couldn't load. Reload the page to try again."** Reload the page; if it keeps happening, try
  another browser.
- **"Only people who can delete docs and sheets can move them to the bin."** Ask an account admin.
- **"Move the sheet to the bin first."** Sheets must be in the bin before they can be deleted forever.
