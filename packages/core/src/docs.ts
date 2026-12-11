import type { UserTx } from "@asr/db";
import { docs, docVersions, profiles } from "@asr/db/schema";
import { and, desc, eq, ilike, isNotNull, isNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { cleanDocTitle, DOC_MAX_HTML_BYTES, docHtmlToText, docSnippet, markdownToDocHtml, sanitizeDocHtml, stripCommentMarks, textToDocHtml, titleFromDoc } from "./doc-format";
import { isMissingFolder, isPermissionDenied, UserFacingError } from "./errors";

/**
 * Docs (docs/DOCS.md): native documents in a client account. Everything runs as the person (row-level security:
 * docs.view reads, docs.edit writes, docs.delete bins and deletes) and the audit trigger logs it.
 */

export type DocScope = { agencyId: string; subAccountId: string; userId: string };
type Scope = DocScope;
export type DocSource = "editor" | "markdown" | "html" | "docx" | "google_doc";
export type DocFormat = "html" | "markdown" | "text";

/** A snapshot at most every 10 minutes of one person's editing; the latest follows the doc until then. */
export const DOC_VERSION_WINDOW_MS = 10 * 60 * 1000;
export const DOC_LIST_LIMIT = 200;

/** Content in any of the formats docs accept, as the doc's stored HTML. */
export function docContentToHtml(content: string, format: DocFormat): string {
  const html = format === "markdown" ? markdownToDocHtml(content) : format === "text" ? textToDocHtml(content) : sanitizeDocHtml(content);
  if (Buffer.byteLength(html, "utf8") > DOC_MAX_HTML_BYTES) throw new UserFacingError("This document is too long (over 2 MB). Split it into several docs, or move big images into the Library.");
  return html;
}

export type DocListItem = {
  id: string;
  title: string;
  snippet: string;
  source: DocSource;
  folderId: string | null;
  libraryFolder: string | null;
  updatedAt: Date;
  /** When the title or text last changed (comment highlights don't count). */
  editedAt: Date;
  createdAt: Date;
  updatedByName: string | null;
  archivedAt: Date | null;
  hasOriginal: boolean;
};

const editor = alias(profiles, "doc_editor");
const creator = alias(profiles, "doc_creator");

/** Docs in the account, newest change first: the live ones, or the bin. `query` matches the title or the text. */
export async function listDocs(
  tx: UserTx,
  subAccountId: string,
  opts: { query?: string; bin?: boolean; folderId?: string | null; libraryFolder?: string | null; limit?: number } = {},
): Promise<DocListItem[]> {
  const q = opts.query?.trim().replace(/[\\%_]/g, (c) => `\\${c}`);
  const rows = await tx
    .select({
      id: docs.id,
      title: docs.title,
      text: sql<string>`left(${docs.text}, 400)`,
      source: docs.source,
      folderId: docs.folderId,
      libraryFolder: docs.libraryFolder,
      updatedAt: docs.updatedAt,
      editedAt: docs.editedAt,
      createdAt: docs.createdAt,
      archivedAt: docs.archivedAt,
      originalPath: docs.originalPath,
      updatedByName: sql<string | null>`coalesce(nullif(${editor.fullName}, ''), ${editor.email})`,
    })
    .from(docs)
    .leftJoin(editor, eq(editor.id, docs.updatedBy))
    .where(
      and(
        eq(docs.subAccountId, subAccountId),
        opts.bin ? isNotNull(docs.archivedAt) : isNull(docs.archivedAt),
        opts.folderId !== undefined ? (opts.folderId === null ? isNull(docs.folderId) : eq(docs.folderId, opts.folderId)) : undefined,
        opts.libraryFolder !== undefined ? (opts.libraryFolder === null ? isNull(docs.libraryFolder) : eq(docs.libraryFolder, opts.libraryFolder)) : undefined,
        q ? or(ilike(docs.title, `%${q}%`), ilike(docs.text, `%${q}%`)) : undefined,
      ),
    )
    .orderBy(desc(docs.updatedAt))
    .limit(Math.min(opts.limit ?? DOC_LIST_LIMIT, DOC_LIST_LIMIT));
  return rows.map(({ text, originalPath, ...r }) => ({ ...r, source: r.source as DocSource, snippet: docSnippet(text), hasOriginal: !!originalPath }));
}

export type Doc = {
  id: string;
  subAccountId: string;
  title: string;
  html: string;
  text: string;
  revision: number;
  source: DocSource;
  folderId: string | null;
  libraryFolder: string | null;
  originalPath: string | null;
  originalName: string | null;
  createdAt: Date;
  updatedAt: Date;
  /** When the title or text last changed, and by whom (updatedByName); comment highlights don't count. */
  editedAt: Date;
  archivedAt: Date | null;
  /** Off: no new comments or replies ("view only"). */
  allowComments: boolean;
  createdByName: string | null;
  updatedByName: string | null;
};

export async function getDoc(tx: UserTx, subAccountId: string, docId: string): Promise<Doc | null> {
  const [row] = await tx
    .select({
      id: docs.id,
      subAccountId: docs.subAccountId,
      title: docs.title,
      html: docs.html,
      text: docs.text,
      revision: docs.revision,
      source: docs.source,
      folderId: docs.folderId,
      libraryFolder: docs.libraryFolder,
      originalPath: docs.originalPath,
      originalName: docs.originalName,
      createdAt: docs.createdAt,
      updatedAt: docs.updatedAt,
      editedAt: docs.editedAt,
      archivedAt: docs.archivedAt,
      allowComments: docs.allowComments,
      createdByName: sql<string | null>`coalesce(nullif(${creator.fullName}, ''), ${creator.email})`,
      updatedByName: sql<string | null>`coalesce(nullif(${editor.fullName}, ''), ${editor.email})`,
    })
    .from(docs)
    .leftJoin(editor, eq(editor.id, docs.updatedBy))
    .leftJoin(creator, eq(creator.id, docs.createdBy))
    .where(and(eq(docs.subAccountId, subAccountId), eq(docs.id, docId)));
  return row ? { ...row, source: row.source as DocSource } : null;
}

async function requireDoc(tx: UserTx, subAccountId: string, docId: string) {
  const doc = await getDoc(tx, subAccountId, docId);
  if (!doc) throw new UserFacingError("No doc with that id in this client account.");
  return doc;
}

function denied(error: unknown, message: string): never {
  if (isPermissionDenied(error)) throw new UserFacingError(message);
  if (isMissingFolder(error, "docs_folder_fk")) throw new UserFacingError("That Library folder doesn't exist in this client account.");
  throw error;
}

export type CreateDocInput = {
  /** A new id chosen beforehand (its images are stored under it before the doc is saved). */
  id?: string;
  title?: string | null;
  /** The body, in `format` (default html). */
  content?: string;
  format?: DocFormat;
  source?: DocSource;
  folderId?: string | null;
  libraryFolder?: string | null;
  original?: { path: string; name: string } | null;
};

/** A new doc. Without a title, the first heading or line names it. Imported docs keep a first version ("Imported"). */
export async function createDoc(tx: UserTx, scope: Scope, input: CreateDocInput = {}): Promise<{ id: string; revision: number }> {
  const html = docContentToHtml(input.content ?? "", input.format ?? "html");
  const title = input.title?.trim() ? cleanDocTitle(input.title) : titleFromDoc(html);
  const source = input.source ?? (input.format === "markdown" ? "markdown" : input.format === "html" && input.content ? "html" : "editor");
  let id: string;
  try {
    const [row] = await tx
      .insert(docs)
      .values({
        ...(input.id ? { id: input.id } : {}),
        agencyId: scope.agencyId,
        subAccountId: scope.subAccountId,
        title,
        html,
        text: docHtmlToText(html),
        source,
        folderId: input.folderId ?? null,
        libraryFolder: input.libraryFolder ?? null,
        originalPath: input.original?.path ?? null,
        originalName: input.original?.name ?? null,
        createdBy: scope.userId,
      })
      .returning({ id: docs.id });
    id = row!.id;
  } catch (error) {
    denied(error, "You can't create docs in this client account.");
  }
  if (source !== "editor") await addVersion(tx, scope, id, 1, title, html, source === "docx" || source === "google_doc" ? "Imported" : "Created");
  return { id, revision: 1 };
}

async function addVersion(tx: UserTx, scope: Scope, docId: string, revision: number, title: string, html: string, label: string | null) {
  // The clock, not the transaction's start: a restore adds two versions in one transaction, and they must sort in order.
  await tx.insert(docVersions).values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, docId, revision, title, html, label, createdBy: scope.userId, createdAt: sql`clock_timestamp()` });
}

/** The newest snapshot follows this person's edits for 10 minutes; after that (or after someone else), a new one. */
async function snapshot(tx: UserTx, scope: Scope, docId: string, revision: number, title: string, html: string) {
  const [latest] = await tx
    .select({ id: docVersions.id, createdBy: docVersions.createdBy, createdAt: docVersions.createdAt, label: docVersions.label })
    .from(docVersions)
    .where(eq(docVersions.docId, docId))
    .orderBy(desc(docVersions.createdAt), desc(docVersions.id))
    .limit(1);
  if (latest && latest.createdBy === scope.userId && !latest.label && Date.now() - latest.createdAt.getTime() < DOC_VERSION_WINDOW_MS) {
    await tx.update(docVersions).set({ revision, title, html }).where(eq(docVersions.id, latest.id));
  } else {
    await addVersion(tx, scope, docId, revision, title, html, null);
  }
}

export class DocConflictError extends UserFacingError {
  readonly revision: number;
  constructor(revision: number) {
    super("Someone else changed this doc while you were editing. Reload to see their changes.", "doc_conflict");
    this.revision = revision;
  }
}

export type SaveDocInput = {
  title?: string;
  html?: string;
  /** The revision the change was made on; a newer one in the database means someone saved in between. */
  baseRevision?: number;
};

/**
 * Saves the title and/or body. With `baseRevision`, a doc saved by someone else in between is refused
 * (DocConflictError, nothing changes). Returns the new revision and time.
 */
export async function saveDoc(tx: UserTx, scope: Scope, docId: string, input: SaveDocInput, opts: { snapshot?: boolean } = {}): Promise<{ revision: number; updatedAt: Date; editedAt: Date; title: string }> {
  const current = await requireDoc(tx, scope.subAccountId, docId);
  if (current.archivedAt) throw new UserFacingError("This doc is archived. Restore it first.");
  if (input.baseRevision !== undefined && input.baseRevision !== current.revision) throw new DocConflictError(current.revision);
  const html = input.html !== undefined ? docContentToHtml(input.html, "html") : current.html;
  const title = input.title !== undefined ? cleanDocTitle(input.title) : current.title;
  if (html === current.html && title === current.title) return { revision: current.revision, updatedAt: current.updatedAt, editedAt: current.editedAt, title };
  let row: { revision: number; updatedAt: Date; editedAt: Date } | undefined;
  try {
    [row] = await tx
      .update(docs)
      .set({ title, html, text: html === current.html ? current.text : docHtmlToText(html), revision: sql`${docs.revision} + 1` })
      .where(and(eq(docs.id, docId), eq(docs.subAccountId, scope.subAccountId), eq(docs.revision, current.revision)))
      .returning({ revision: docs.revision, updatedAt: docs.updatedAt, editedAt: docs.editedAt });
  } catch (error) {
    denied(error, "You can view this doc but not edit it.");
  }
  if (!row) {
    // Row-level security hid the row from the update (view only), or a save landed in between.
    const again = await getDoc(tx, scope.subAccountId, docId);
    if (again && again.revision !== current.revision) throw new DocConflictError(again.revision);
    throw new UserFacingError("You can view this doc but not edit it.");
  }
  // Adding or removing a comment highlight isn't an edit: no new version for it.
  const marksOnly = title === current.title && stripCommentMarks(html) === stripCommentMarks(current.html);
  if (opts.snapshot !== false && !marksOnly) await snapshot(tx, scope, docId, row.revision, title, html);
  return { ...row, title };
}

/** Adds content at the end (or the start) of a doc: AI apps adding a section without rewriting the rest. */
export async function appendToDoc(tx: UserTx, scope: Scope, docId: string, content: string, format: DocFormat, at: "end" | "start" = "end") {
  const current = await requireDoc(tx, scope.subAccountId, docId);
  const added = docContentToHtml(content, format);
  return saveDoc(tx, scope, docId, { html: at === "end" ? `${current.html}${added}` : `${added}${current.html}`, baseRevision: current.revision });
}

/** Moves a doc into a Library folder (or out of every folder, with nulls). */
export async function moveDoc(tx: UserTx, scope: Scope, docId: string, to: { folderId: string | null; libraryFolder: string | null }) {
  await requireDoc(tx, scope.subAccountId, docId);
  const rows = await tx
    .update(docs)
    .set({ folderId: to.folderId, libraryFolder: to.libraryFolder })
    .where(and(eq(docs.id, docId), eq(docs.subAccountId, scope.subAccountId)))
    .returning({ id: docs.id })
    .catch((e) => denied(e, "You can't move this doc."));
  if (!rows.length) throw new UserFacingError("You can't move this doc.");
}

/** Bin (archived) or restore. Needs docs.delete. */
/** Moves a doc to the bin (the Library's Archived) or back. Returns the Library folder it sits in. */
export async function setDocBinned(tx: UserTx, scope: Scope, docId: string, binned: boolean): Promise<{ folderId: string | null }> {
  await requireDoc(tx, scope.subAccountId, docId);
  const rows = await tx
    .update(docs)
    .set({ archivedAt: binned ? new Date() : null })
    .where(and(eq(docs.id, docId), eq(docs.subAccountId, scope.subAccountId)))
    .returning({ id: docs.id, folderId: docs.folderId })
    .catch((e) => denied(e, "Only people who can delete docs and sheets can delete or restore them."));
  if (!rows.length) throw new UserFacingError("Only people who can delete docs and sheets can delete or restore them.");
  return { folderId: rows[0]!.folderId };
}

/** Deletes a binned doc for good (and its versions). Returns the original file's Storage path, if any, to remove. */
export async function deleteDocForever(tx: UserTx, subAccountId: string, docId: string): Promise<{ originalPath: string | null }> {
  const doc = await requireDoc(tx, subAccountId, docId);
  if (!doc.archivedAt) throw new UserFacingError("Delete the doc first (it moves to Archived), then delete it forever.");
  const rows = await tx.delete(docs).where(and(eq(docs.id, docId), eq(docs.subAccountId, subAccountId))).returning({ id: docs.id });
  if (!rows.length) throw new UserFacingError("Only people who can delete docs can delete them for good.");
  return { originalPath: doc.originalPath };
}

export type DocVersionItem = { id: string; revision: number; title: string; label: string | null; createdAt: Date; updatedAt: Date; createdByName: string | null; text: string };

/** The doc's history, newest first. */
export async function listDocVersions(tx: UserTx, subAccountId: string, docId: string): Promise<DocVersionItem[]> {
  const author = alias(profiles, "version_author");
  const rows = await tx
    .select({
      id: docVersions.id,
      revision: docVersions.revision,
      title: docVersions.title,
      label: docVersions.label,
      createdAt: docVersions.createdAt,
      updatedAt: docVersions.updatedAt,
      createdByName: sql<string | null>`coalesce(nullif(${author.fullName}, ''), ${author.email})`,
      html: docVersions.html,
    })
    .from(docVersions)
    .leftJoin(author, eq(author.id, docVersions.createdBy))
    .where(and(eq(docVersions.subAccountId, subAccountId), eq(docVersions.docId, docId)))
    .orderBy(desc(docVersions.createdAt), desc(docVersions.id));
  return rows.map(({ html, ...r }) => ({ ...r, text: docSnippet(docHtmlToText(html), 200) }));
}

export async function getDocVersion(tx: UserTx, subAccountId: string, docId: string, versionId: string) {
  const [row] = await tx
    .select({ id: docVersions.id, revision: docVersions.revision, title: docVersions.title, html: docVersions.html, label: docVersions.label, createdAt: docVersions.createdAt })
    .from(docVersions)
    .where(and(eq(docVersions.subAccountId, subAccountId), eq(docVersions.docId, docId), eq(docVersions.id, versionId)));
  return row ?? null;
}

/** Puts an old version back. The doc as it was is kept first ("Before restore"), so a restore can be undone. */
export async function restoreDocVersion(tx: UserTx, scope: Scope, docId: string, versionId: string) {
  const current = await requireDoc(tx, scope.subAccountId, docId);
  const version = await getDocVersion(tx, scope.subAccountId, docId, versionId);
  if (!version) throw new UserFacingError("No version with that id for this doc.");
  try {
    await addVersion(tx, scope, docId, current.revision, current.title, current.html, "Before restore");
  } catch (error) {
    denied(error, "You can view this doc but not edit it.");
  }
  const saved = await saveDoc(tx, scope, docId, { title: version.title, html: version.html, baseRevision: current.revision }, { snapshot: false });
  // Start a fresh snapshot after the restore, so the next edits don't overwrite the restored version.
  await addVersion(tx, scope, docId, saved.revision, version.title, version.html, `Restored from ${version.createdAt.toISOString().slice(0, 16).replace("T", " ")} UTC`);
  return saved;
}

/** Names a version ("Sent to client"), so it stands out in the history and is never merged into. */
export async function nameDocVersion(tx: UserTx, scope: Scope, docId: string, versionId: string, label: string | null) {
  const clean = label?.replace(/\s+/g, " ").trim().slice(0, 100) || null;
  const rows = await tx
    .update(docVersions)
    .set({ label: clean })
    .where(and(eq(docVersions.subAccountId, scope.subAccountId), eq(docVersions.docId, docId), eq(docVersions.id, versionId)))
    .returning({ id: docVersions.id });
  if (!rows.length) throw new UserFacingError("Only the person who made a version can name it.");
}

/** Saves the doc as it is now as a named version (the "Name current version" button). */
export async function nameCurrentDocVersion(tx: UserTx, scope: Scope, docId: string, label: string) {
  const current = await requireDoc(tx, scope.subAccountId, docId);
  const clean = label.replace(/\s+/g, " ").trim().slice(0, 100);
  if (!clean) throw new UserFacingError("Give the version a name.");
  try {
    await addVersion(tx, scope, docId, current.revision, current.title, current.html, clean);
  } catch (error) {
    denied(error, "You can view this doc but not edit it.");
  }
}
