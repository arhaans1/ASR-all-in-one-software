import { sql } from "drizzle-orm";
import { type AnyPgColumn, boolean, check, foreignKey, index, integer, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { profiles, subAccounts } from "./tenancy";

/**
 * Native documents (docs/DOCS.md): Google Docs style pages written in the app's editor, pushed in by AI apps over
 * MCP (Markdown or HTML), or imported from Word / Google Docs. The body is sanitized HTML in a fixed set of tags
 * (@asr/core doc-format), so every reader (editor, print, Markdown, Word export) understands the same thing.
 * `text` is its plain text, for search and previews.
 *
 * A doc is a file item of the Library (media_folders, docs/ONBOARDING-REVAMP.md §4): `folder_id` points at one of its
 * folders (no foreign key yet; added once the Library's table ships), `library_folder` at the top-level library folder.
 * Both empty: the account's Docs list only.
 *
 * Saves are optimistic: `revision` goes up by one on every save, and a save that names an older revision is refused
 * (someone else saved in between). `updated_by` and `edited_at` are set by the database: the last person who changed
 * the title or the text, and when. A save that only adds or removes comment highlights (doc_comments) changes neither.
 */
export const docs = pgTable(
  "docs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    folderId: uuid("folder_id"),
    libraryFolder: text("library_folder"),
    title: text("title").notNull().default("Untitled document"),
    html: text("html").notNull().default(""),
    text: text("text").notNull().default(""),
    revision: integer("revision").notNull().default(1),
    /** Where the doc came from: editor, markdown, html, docx, google_doc. */
    source: text("source").notNull().default("editor"),
    /** The imported file, kept for download (private "docs" Storage bucket: "<sub_account_id>/<doc_id>/<file>"). */
    originalPath: text("original_path"),
    originalName: text("original_name"),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    updatedBy: uuid("updated_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    /** In the bin (needs docs.delete): restored from there, or deleted for good. */
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    /** When the title or text last changed (updated_at also moves for comment highlights, moves and settings). */
    editedAt: timestamp("edited_at", { withTimezone: true }).notNull().defaultNow(),
    /** Off: nobody can add comments or replies ("view only"); the comments already there stay. Editors switch it. */
    allowComments: boolean("allow_comments").notNull().default(true),
  },
  (t) => [
    foreignKey({ name: "docs_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("docs_id_sub_key").on(t.id, t.subAccountId),
    index("docs_sub_account_idx").on(t.subAccountId, t.updatedAt.desc()),
    index("docs_folder_idx").on(t.folderId),
    check("docs_title_check", sql`length(btrim(${t.title})) between 1 and 200`),
    check("docs_size_check", sql`octet_length(${t.html}) <= 2000000 and octet_length(${t.text}) <= 1000000`),
    check("docs_source_check", sql`${t.source} in ('editor', 'markdown', 'html', 'docx', 'google_doc')`),
    check("docs_library_folder_check", sql`${t.libraryFolder} is null or ${t.libraryFolder} ~ '^[a-z_]{1,40}$'`),
    check("docs_original_check", sql`(${t.originalPath} is null) = (${t.originalName} is null) and (${t.originalPath} is null or split_part(${t.originalPath}, '/', 1) = ${t.subAccountId}::text)`),
    check("docs_revision_check", sql`${t.revision} >= 1`),
  ],
);

/**
 * Version history: a snapshot of a doc at most every 10 minutes of editing (the latest one follows the doc until
 * the next window), plus one before every restore and import. Up to 100 per doc (oldest dropped).
 */
export const docVersions = pgTable(
  "doc_versions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    docId: uuid("doc_id").notNull(),
    revision: integer("revision").notNull(),
    title: text("title").notNull(),
    html: text("html").notNull(),
    /** A name someone gave it ("Sent to client"), or why it was taken ("Before restore"). */
    label: text("label"),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "doc_versions_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "doc_versions_doc_fk", columns: [t.docId, t.subAccountId], foreignColumns: [docs.id, docs.subAccountId] }).onDelete("cascade"),
    index("doc_versions_doc_idx").on(t.docId, t.createdAt.desc()),
    check("doc_versions_size_check", sql`octet_length(${t.html}) <= 2000000`),
    check("doc_versions_label_check", sql`${t.label} is null or length(${t.label}) between 1 and 100`),
  ],
);

/**
 * Comments, Google Docs style (docs/DOCS.md "Comments"). A thread starts with a comment (`parent_id` empty) and holds
 * its replies (one level). A thread on a piece of text is anchored by a comment mark in the doc itself
 * (`<span data-comment="<thread id>">` in docs.html), so the highlight moves with the text as people edit; `quote` is
 * the text as it was when the comment was made (shown in the sidebar, and used to find the text again when a doc's
 * content is replaced over MCP). A thread without a quote is about the whole doc.
 *
 * Anyone who can view the doc can comment (unless the doc's comments are off); people edit and delete their own
 * comments, anyone who can comment resolves and reopens threads, and docs.delete deletes anyone's. `mentions`: the
 * people @mentioned in the body, alerted in the app and by email (app.notify_doc_comment).
 */
export const docComments = pgTable(
  "doc_comments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    docId: uuid("doc_id").notNull(),
    parentId: uuid("parent_id").references((): AnyPgColumn => docComments.id, { onDelete: "cascade" }),
    body: text("body").notNull(),
    quote: text("quote"),
    mentions: uuid("mentions").array().notNull().default(sql`'{}'::uuid[]`),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    resolvedBy: uuid("resolved_by").references(() => profiles.id, { onDelete: "set null" }),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    editedAt: timestamp("edited_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "doc_comments_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "doc_comments_doc_fk", columns: [t.docId, t.subAccountId], foreignColumns: [docs.id, docs.subAccountId] }).onDelete("cascade"),
    index("doc_comments_doc_idx").on(t.docId, t.createdAt),
    index("doc_comments_parent_idx").on(t.parentId),
    check("doc_comments_body_check", sql`length(btrim(${t.body})) between 1 and 10000`),
    check("doc_comments_quote_check", sql`${t.quote} is null or length(${t.quote}) between 1 and 2000`),
    check("doc_comments_mentions_check", sql`cardinality(${t.mentions}) <= 20`),
    check("doc_comments_reply_check", sql`${t.parentId} is null or (${t.quote} is null and ${t.resolvedAt} is null)`),
  ],
);
