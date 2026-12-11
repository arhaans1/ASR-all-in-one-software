import type { UserTx } from "@asr/db";
import { profiles, sheets, sheetVersions } from "@asr/db/schema";
import { and, desc, eq, ilike, isNotNull, isNull, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { isMissingFolder, isPermissionDenied, UserFacingError } from "./errors";
import { cleanSheetTitle, cleanWorkbook, newWorkbook, stableJson, workbookText, type Workbook } from "./sheet-format";

/**
 * Sheets (docs/SHEETS.md): native spreadsheets in a client account. Same rules as docs: everything runs as the person
 * (row-level security: docs.view reads, docs.edit writes, docs.delete bins and deletes) and the audit trigger logs it.
 */

export type SheetScope = { agencyId: string; subAccountId: string; userId: string };
type Scope = SheetScope;
export type SheetSource = "editor" | "mcp" | "csv" | "xlsx";

/** A snapshot at most every 10 minutes of one person's editing; the latest follows the sheet until then. */
export const SHEET_VERSION_WINDOW_MS = 10 * 60 * 1000;
export const SHEET_LIST_LIMIT = 200;

export type SheetListItem = {
  id: string;
  title: string;
  snippet: string;
  source: SheetSource;
  folderId: string | null;
  libraryFolder: string | null;
  tabs: number;
  updatedAt: Date;
  editedAt: Date;
  createdAt: Date;
  updatedByName: string | null;
  archivedAt: Date | null;
};

const editor = alias(profiles, "sheet_editor");
const creator = alias(profiles, "sheet_creator");

function snippet(text: string, max = 160) {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

/** Sheets in the account, newest change first: the live ones, or the bin. `query` matches the title or the cells' text. */
export async function listSheets(
  tx: UserTx,
  subAccountId: string,
  opts: { query?: string; bin?: boolean; folderId?: string | null; libraryFolder?: string | null; limit?: number } = {},
): Promise<SheetListItem[]> {
  const q = opts.query?.trim().replace(/[\\%_]/g, (c) => `\\${c}`);
  const rows = await tx
    .select({
      id: sheets.id,
      title: sheets.title,
      text: sql<string>`left(${sheets.text}, 400)`,
      source: sheets.source,
      folderId: sheets.folderId,
      libraryFolder: sheets.libraryFolder,
      tabs: sql<number>`coalesce(jsonb_array_length(${sheets.data}->'sheetOrder'), 1)::int`,
      updatedAt: sheets.updatedAt,
      editedAt: sheets.editedAt,
      createdAt: sheets.createdAt,
      archivedAt: sheets.archivedAt,
      updatedByName: sql<string | null>`coalesce(nullif(${editor.fullName}, ''), ${editor.email})`,
    })
    .from(sheets)
    .leftJoin(editor, eq(editor.id, sheets.updatedBy))
    .where(
      and(
        eq(sheets.subAccountId, subAccountId),
        opts.bin ? isNotNull(sheets.archivedAt) : isNull(sheets.archivedAt),
        opts.folderId !== undefined ? (opts.folderId === null ? isNull(sheets.folderId) : eq(sheets.folderId, opts.folderId)) : undefined,
        opts.libraryFolder !== undefined ? (opts.libraryFolder === null ? isNull(sheets.libraryFolder) : eq(sheets.libraryFolder, opts.libraryFolder)) : undefined,
        q ? or(ilike(sheets.title, `%${q}%`), ilike(sheets.text, `%${q}%`)) : undefined,
      ),
    )
    .orderBy(desc(sheets.updatedAt))
    .limit(Math.min(opts.limit ?? SHEET_LIST_LIMIT, SHEET_LIST_LIMIT));
  return rows.map(({ text, ...r }) => ({ ...r, source: r.source as SheetSource, snippet: snippet(text.split("\n").slice(1).join(" ")) }));
}

export type Sheet = {
  id: string;
  subAccountId: string;
  title: string;
  data: Workbook;
  revision: number;
  source: SheetSource;
  folderId: string | null;
  libraryFolder: string | null;
  createdAt: Date;
  updatedAt: Date;
  editedAt: Date;
  archivedAt: Date | null;
  createdByName: string | null;
  updatedByName: string | null;
};

export async function getSheet(tx: UserTx, subAccountId: string, sheetId: string): Promise<Sheet | null> {
  if (!/^[0-9a-f-]{36}$/i.test(sheetId)) return null;
  const [row] = await tx
    .select({
      id: sheets.id,
      subAccountId: sheets.subAccountId,
      title: sheets.title,
      data: sheets.data,
      revision: sheets.revision,
      source: sheets.source,
      folderId: sheets.folderId,
      libraryFolder: sheets.libraryFolder,
      createdAt: sheets.createdAt,
      updatedAt: sheets.updatedAt,
      editedAt: sheets.editedAt,
      archivedAt: sheets.archivedAt,
      createdByName: sql<string | null>`coalesce(nullif(${creator.fullName}, ''), ${creator.email})`,
      updatedByName: sql<string | null>`coalesce(nullif(${editor.fullName}, ''), ${editor.email})`,
    })
    .from(sheets)
    .leftJoin(editor, eq(editor.id, sheets.updatedBy))
    .leftJoin(creator, eq(creator.id, sheets.createdBy))
    .where(and(eq(sheets.subAccountId, subAccountId), eq(sheets.id, sheetId)));
  return row ? { ...row, data: row.data as Workbook, source: row.source as SheetSource } : null;
}

/** Just the revision and when it changed: the editor's 10-second check for other people's saves. */
export async function getSheetRevision(tx: UserTx, subAccountId: string, sheetId: string) {
  const [row] = await tx
    .select({ revision: sheets.revision, editedAt: sheets.editedAt, title: sheets.title, archivedAt: sheets.archivedAt })
    .from(sheets)
    .where(and(eq(sheets.subAccountId, subAccountId), eq(sheets.id, sheetId)));
  return row ?? null;
}

export async function requireSheet(tx: UserTx, subAccountId: string, sheetId: string) {
  const sheet = await getSheet(tx, subAccountId, sheetId);
  if (!sheet) throw new UserFacingError("No sheet with that id in this client account.");
  return sheet;
}

function denied(error: unknown, message: string): never {
  if (isPermissionDenied(error)) throw new UserFacingError(message);
  if (isMissingFolder(error, "sheets_folder_fk")) throw new UserFacingError("That Library folder doesn't exist in this client account.");
  throw error;
}

export type CreateSheetInput = {
  title?: string | null;
  /** A whole workbook snapshot (an import); without it, an empty sheet with `tabs`. */
  data?: unknown;
  tabs?: string[];
  source?: SheetSource;
  folderId?: string | null;
  libraryFolder?: string | null;
};

export async function createSheet(tx: UserTx, scope: Scope, input: CreateSheetInput = {}): Promise<{ id: string; revision: number; data: Workbook }> {
  const data = input.data !== undefined ? cleanWorkbook(input.data) : newWorkbook(input.tabs);
  const title = cleanSheetTitle(input.title);
  const source = input.source ?? "editor";
  let id: string;
  try {
    const [row] = await tx
      .insert(sheets)
      .values({
        agencyId: scope.agencyId,
        subAccountId: scope.subAccountId,
        title,
        data,
        text: workbookText(data),
        source,
        folderId: input.folderId ?? null,
        libraryFolder: input.libraryFolder ?? null,
        createdBy: scope.userId,
      })
      .returning({ id: sheets.id });
    id = row!.id;
  } catch (error) {
    denied(error, "You can't create sheets in this client account.");
  }
  if (source === "csv" || source === "xlsx") await addVersion(tx, scope, id, 1, title, data, "Imported");
  return { id, revision: 1, data };
}

async function addVersion(tx: UserTx, scope: Scope, sheetId: string, revision: number, title: string, data: Workbook, label: string | null) {
  await tx.insert(sheetVersions).values({
    agencyId: scope.agencyId,
    subAccountId: scope.subAccountId,
    sheetId,
    revision,
    title,
    data,
    label,
    createdBy: scope.userId,
    createdAt: sql`clock_timestamp()`,
  });
}

async function snapshot(tx: UserTx, scope: Scope, sheetId: string, revision: number, title: string, data: Workbook) {
  const [latest] = await tx
    .select({ id: sheetVersions.id, createdBy: sheetVersions.createdBy, createdAt: sheetVersions.createdAt, label: sheetVersions.label })
    .from(sheetVersions)
    .where(eq(sheetVersions.sheetId, sheetId))
    .orderBy(desc(sheetVersions.createdAt), desc(sheetVersions.id))
    .limit(1);
  if (latest && latest.createdBy === scope.userId && !latest.label && Date.now() - latest.createdAt.getTime() < SHEET_VERSION_WINDOW_MS) {
    await tx.update(sheetVersions).set({ revision, title, data }).where(eq(sheetVersions.id, latest.id));
  } else {
    await addVersion(tx, scope, sheetId, revision, title, data, null);
  }
}

export class SheetConflictError extends UserFacingError {
  readonly revision: number;
  constructor(revision: number) {
    super("Someone else changed this sheet while you were editing.", "sheet_conflict");
    this.revision = revision;
  }
}

export type SaveSheetInput = {
  title?: string;
  data?: unknown;
  /** The revision the change was made on; a newer one in the database means someone saved in between. */
  baseRevision?: number;
};

/**
 * Saves the title and/or the workbook. With `baseRevision`, a sheet saved by someone else in between is refused
 * (SheetConflictError, nothing changes): the editor then merges and saves again.
 */
export async function saveSheet(
  tx: UserTx,
  scope: Scope,
  sheetId: string,
  input: SaveSheetInput,
  opts: { snapshot?: boolean; current?: Sheet } = {},
): Promise<{ revision: number; updatedAt: Date; editedAt: Date; title: string }> {
  const current = opts.current ?? (await requireSheet(tx, scope.subAccountId, sheetId));
  if (current.archivedAt) throw new UserFacingError("This sheet is archived. Restore it first.");
  if (input.baseRevision !== undefined && input.baseRevision !== current.revision) throw new SheetConflictError(current.revision);
  const data = input.data !== undefined ? cleanWorkbook(input.data) : current.data;
  const title = input.title !== undefined ? cleanSheetTitle(input.title) : current.title;
  const dataChanged = input.data !== undefined && stableJson(data) !== stableJson(current.data);
  if (!dataChanged && title === current.title) return { revision: current.revision, updatedAt: current.updatedAt, editedAt: current.editedAt, title };
  let row: { revision: number; updatedAt: Date; editedAt: Date } | undefined;
  try {
    [row] = await tx
      .update(sheets)
      .set({ title, ...(dataChanged ? { data, text: workbookText(data) } : {}), revision: sql`${sheets.revision} + 1` })
      .where(and(eq(sheets.id, sheetId), eq(sheets.subAccountId, scope.subAccountId), eq(sheets.revision, current.revision)))
      .returning({ revision: sheets.revision, updatedAt: sheets.updatedAt, editedAt: sheets.editedAt });
  } catch (error) {
    denied(error, "You can view this sheet but not edit it.");
  }
  if (!row) {
    const again = await getSheetRevision(tx, scope.subAccountId, sheetId);
    if (again && again.revision !== current.revision) throw new SheetConflictError(again.revision);
    throw new UserFacingError("You can view this sheet but not edit it.");
  }
  if (opts.snapshot !== false) await snapshot(tx, scope, sheetId, row.revision, title, data);
  return { ...row, title };
}

/**
 * Runs a change on the sheet as it is now and saves it (the MCP's tools). The change gets the current workbook and
 * returns the new one; a save in between is retried once on the newer sheet.
 */
export async function changeSheet<R extends { data: Workbook }>(
  tx: UserTx,
  scope: Scope,
  sheetId: string,
  change: (data: Workbook) => R | Promise<R>,
): Promise<R & { revision: number }> {
  for (let attempt = 0; ; attempt++) {
    const current = await requireSheet(tx, scope.subAccountId, sheetId);
    if (current.archivedAt) throw new UserFacingError("This sheet is archived. Restore it first.");
    const result = await change(current.data);
    try {
      const saved = await saveSheet(tx, scope, sheetId, { data: result.data, baseRevision: current.revision }, { current });
      return { ...result, revision: saved.revision };
    } catch (error) {
      if (error instanceof SheetConflictError && attempt === 0) continue;
      throw error;
    }
  }
}

export async function renameSheet(tx: UserTx, scope: Scope, sheetId: string, title: string) {
  return saveSheet(tx, scope, sheetId, { title });
}

/** Moves a sheet into a Library folder (or out of every folder, with nulls). */
export async function moveSheet(tx: UserTx, scope: Scope, sheetId: string, to: { folderId: string | null; libraryFolder: string | null }) {
  await requireSheet(tx, scope.subAccountId, sheetId);
  const rows = await tx
    .update(sheets)
    .set({ folderId: to.folderId, libraryFolder: to.libraryFolder })
    .where(and(eq(sheets.id, sheetId), eq(sheets.subAccountId, scope.subAccountId)))
    .returning({ id: sheets.id })
    .catch((e) => denied(e, "You can't move this sheet."));
  if (!rows.length) throw new UserFacingError("You can't move this sheet.");
}

/** Bin (archived) or restore. Needs docs.delete. */
/** Moves a sheet to the bin (the Library's Archived) or back. Returns the Library folder it sits in. */
export async function setSheetBinned(tx: UserTx, scope: Scope, sheetId: string, binned: boolean): Promise<{ folderId: string | null }> {
  await requireSheet(tx, scope.subAccountId, sheetId);
  const rows = await tx
    .update(sheets)
    .set({ archivedAt: binned ? new Date() : null })
    .where(and(eq(sheets.id, sheetId), eq(sheets.subAccountId, scope.subAccountId)))
    .returning({ id: sheets.id, folderId: sheets.folderId })
    .catch((e) => denied(e, "Only people who can delete docs and sheets can delete or restore them."));
  if (!rows.length) throw new UserFacingError("Only people who can delete docs and sheets can delete or restore them.");
  return { folderId: rows[0]!.folderId };
}

/** Deletes a binned sheet for good (and its versions). */
export async function deleteSheetForever(tx: UserTx, subAccountId: string, sheetId: string) {
  const sheet = await requireSheet(tx, subAccountId, sheetId);
  if (!sheet.archivedAt) throw new UserFacingError("Delete the sheet first (it moves to Archived), then delete it forever.");
  const rows = await tx.delete(sheets).where(and(eq(sheets.id, sheetId), eq(sheets.subAccountId, subAccountId))).returning({ id: sheets.id });
  if (!rows.length) throw new UserFacingError("Only people who can delete docs and sheets can delete them for good.");
}

/** A copy in the same folder ("Copy of …"), with a fresh history. */
export async function duplicateSheet(tx: UserTx, scope: Scope, sheetId: string) {
  const sheet = await requireSheet(tx, scope.subAccountId, sheetId);
  return createSheet(tx, scope, { title: `Copy of ${sheet.title}`.slice(0, 200), data: sheet.data, folderId: sheet.folderId, libraryFolder: sheet.libraryFolder });
}

export type SheetVersionItem = { id: string; revision: number; title: string; label: string | null; createdAt: Date; updatedAt: Date; createdByName: string | null; tabs: number };

/** The sheet's history, newest first. */
export async function listSheetVersions(tx: UserTx, subAccountId: string, sheetId: string): Promise<SheetVersionItem[]> {
  const author = alias(profiles, "version_author");
  return tx
    .select({
      id: sheetVersions.id,
      revision: sheetVersions.revision,
      title: sheetVersions.title,
      label: sheetVersions.label,
      createdAt: sheetVersions.createdAt,
      updatedAt: sheetVersions.updatedAt,
      createdByName: sql<string | null>`coalesce(nullif(${author.fullName}, ''), ${author.email})`,
      tabs: sql<number>`coalesce(jsonb_array_length(${sheetVersions.data}->'sheetOrder'), 1)::int`,
    })
    .from(sheetVersions)
    .leftJoin(author, eq(author.id, sheetVersions.createdBy))
    .where(and(eq(sheetVersions.subAccountId, subAccountId), eq(sheetVersions.sheetId, sheetId)))
    .orderBy(desc(sheetVersions.createdAt), desc(sheetVersions.id));
}

export async function getSheetVersion(tx: UserTx, subAccountId: string, sheetId: string, versionId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(versionId)) return null;
  const [row] = await tx
    .select({ id: sheetVersions.id, revision: sheetVersions.revision, title: sheetVersions.title, data: sheetVersions.data, label: sheetVersions.label, createdAt: sheetVersions.createdAt })
    .from(sheetVersions)
    .where(and(eq(sheetVersions.subAccountId, subAccountId), eq(sheetVersions.sheetId, sheetId), eq(sheetVersions.id, versionId)));
  return row ? { ...row, data: row.data as Workbook } : null;
}

/** Puts an old version back. The sheet as it was is kept first ("Before restore"), so a restore can be undone. */
export async function restoreSheetVersion(tx: UserTx, scope: Scope, sheetId: string, versionId: string) {
  const current = await requireSheet(tx, scope.subAccountId, sheetId);
  const version = await getSheetVersion(tx, scope.subAccountId, sheetId, versionId);
  if (!version) throw new UserFacingError("No version with that id for this sheet.");
  try {
    await addVersion(tx, scope, sheetId, current.revision, current.title, current.data, "Before restore");
  } catch (error) {
    denied(error, "You can view this sheet but not edit it.");
  }
  const saved = await saveSheet(tx, scope, sheetId, { title: version.title, data: version.data, baseRevision: current.revision }, { snapshot: false, current });
  await addVersion(tx, scope, sheetId, saved.revision, version.title, cleanWorkbook(version.data), `Restored from ${version.createdAt.toISOString().slice(0, 16).replace("T", " ")} UTC`);
  return saved;
}

/** Names a version ("Sent to client"), so it stands out in the history and is never merged into. */
export async function nameSheetVersion(tx: UserTx, scope: Scope, sheetId: string, versionId: string, label: string | null) {
  const clean = label?.replace(/\s+/g, " ").trim().slice(0, 100) || null;
  const rows = await tx
    .update(sheetVersions)
    .set({ label: clean })
    .where(and(eq(sheetVersions.subAccountId, scope.subAccountId), eq(sheetVersions.sheetId, sheetId), eq(sheetVersions.id, versionId)))
    .returning({ id: sheetVersions.id });
  if (!rows.length) throw new UserFacingError("Only the person who made a version can name it.");
}

/** Saves the sheet as it is now as a named version. */
export async function nameCurrentSheetVersion(tx: UserTx, scope: Scope, sheetId: string, label: string) {
  const current = await requireSheet(tx, scope.subAccountId, sheetId);
  const clean = label.replace(/\s+/g, " ").trim().slice(0, 100);
  if (!clean) throw new UserFacingError("Give the version a name.");
  try {
    await addVersion(tx, scope, sheetId, current.revision, current.title, current.data, clean);
  } catch (error) {
    denied(error, "You can view this sheet but not edit it.");
  }
}
