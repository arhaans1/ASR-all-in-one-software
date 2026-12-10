import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, jsonb, pgTable, text, timestamp, unique, uuid, type AnyPgColumn } from "drizzle-orm/pg-core";
import { profiles, subAccounts } from "./tenancy";

/**
 * Native spreadsheets (docs/SHEETS.md), Google Sheets style, on the Univer engine. `data` is the Univer workbook
 * snapshot (tabs, sparse cell data with values / formulas / style ids, merges, frozen panes, sizes, shared styles and
 * plugin resources), checked and cleaned by @asr/core sheet-format before every save. `text` is a plain-text summary
 * (tab names and the first cells), for search and previews.
 *
 * Same access as docs (the docs.* keys) and the same Library placement (`folder_id` / `library_folder`). Saves are
 * optimistic like docs: `revision` goes up by one on every save, and a save naming an older revision is refused (the
 * editor then merges cell by cell). `updated_by` and `edited_at` are set by the database.
 */
export const sheets = pgTable(
  "sheets",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    folderId: uuid("folder_id"),
    libraryFolder: text("library_folder"),
    title: text("title").notNull().default("Untitled spreadsheet"),
    data: jsonb("data").notNull(),
    text: text("text").notNull().default(""),
    revision: integer("revision").notNull().default(1),
    /** Where the sheet came from: editor, mcp, csv, xlsx. */
    source: text("source").notNull().default("editor"),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    updatedBy: uuid("updated_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    /** In the bin (needs docs.delete): restored from there, or deleted for good. */
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    /** When the title or the data last changed (updated_at also moves for moves and settings). */
    editedAt: timestamp("edited_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "sheets_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("sheets_id_sub_key").on(t.id, t.subAccountId),
    index("sheets_sub_account_idx").on(t.subAccountId, t.updatedAt.desc()),
    index("sheets_folder_idx").on(t.folderId),
    check("sheets_title_check", sql`length(btrim(${t.title})) between 1 and 200`),
    check("sheets_data_check", sql`jsonb_typeof(${t.data}) = 'object' and octet_length(${t.data}::text) <= 10485760`),
    check("sheets_text_check", sql`octet_length(${t.text}) <= 200000`),
    check("sheets_source_check", sql`${t.source} in ('editor', 'mcp', 'csv', 'xlsx')`),
    check("sheets_library_folder_check", sql`${t.libraryFolder} is null or ${t.libraryFolder} ~ '^[a-z_]{1,40}$'`),
    check("sheets_revision_check", sql`${t.revision} >= 1`),
  ],
);

/**
 * Version history, same rules as doc_versions: a snapshot at most every 10 minutes of editing per person (the latest
 * follows the sheet until the next window), plus named versions, one before every restore and imports. Newest 100 kept.
 */
export const sheetVersions = pgTable(
  "sheet_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    sheetId: uuid("sheet_id").notNull(),
    revision: integer("revision").notNull(),
    title: text("title").notNull(),
    data: jsonb("data").notNull(),
    /** A name someone gave it ("Sent to client"), or why it was taken ("Before restore"). */
    label: text("label"),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "sheet_versions_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "sheet_versions_sheet_fk", columns: [t.sheetId, t.subAccountId], foreignColumns: [sheets.id, sheets.subAccountId] }).onDelete("cascade"),
    index("sheet_versions_sheet_idx").on(t.sheetId, t.createdAt.desc()),
    check("sheet_versions_data_check", sql`octet_length(${t.data}::text) <= 10485760`),
    check("sheet_versions_label_check", sql`${t.label} is null or length(${t.label}) between 1 and 100`),
  ],
);

/**
 * Comments on cells, Google Sheets style (docs/SHEETS.md "Comments"). A thread starts with a comment on a cell
 * (`tab_id` is the Univer tab id, `cell` its A1 address, e.g. "B3") and holds its replies (one level; replies have no
 * cell). The editor shows them in Univer's own comment panel and moves `cell` when rows or columns are inserted or
 * deleted above or left of it (people who can edit save the new addresses).
 *
 * Same rules as doc comments: anyone who can view the sheet comments (not in the bin); people edit and delete their
 * own; anyone who can comment resolves and reopens; docs.delete deletes anyone's; only editors move a thread's cell.
 * `mentions`: the people @mentioned, alerted in the app (app.notify_sheet_comment).
 */
export const sheetComments = pgTable(
  "sheet_comments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    sheetId: uuid("sheet_id").notNull(),
    parentId: uuid("parent_id").references((): AnyPgColumn => sheetComments.id, { onDelete: "cascade" }),
    tabId: text("tab_id"),
    cell: text("cell"),
    body: text("body").notNull(),
    mentions: uuid("mentions").array().notNull().default(sql`'{}'::uuid[]`),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolvedBy: uuid("resolved_by").references(() => profiles.id, { onDelete: "set null" }),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    editedAt: timestamp("edited_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "sheet_comments_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "sheet_comments_sheet_fk", columns: [t.sheetId, t.subAccountId], foreignColumns: [sheets.id, sheets.subAccountId] }).onDelete("cascade"),
    index("sheet_comments_sheet_idx").on(t.sheetId, t.createdAt),
    index("sheet_comments_parent_idx").on(t.parentId),
    check("sheet_comments_body_check", sql`length(btrim(${t.body})) between 1 and 10000`),
    check("sheet_comments_mentions_check", sql`cardinality(${t.mentions}) <= 20`),
    check(
      "sheet_comments_place_check",
      sql`(${t.parentId} is null and ${t.tabId} is not null and ${t.cell} is not null and ${t.tabId} ~ '^[A-Za-z0-9_-]{1,64}$' and ${t.cell} ~ '^[A-Z]{1,3}[1-9][0-9]{0,5}$') or (${t.parentId} is not null and ${t.tabId} is null and ${t.cell} is null and ${t.resolvedAt} is null)`,
    ),
  ],
);
