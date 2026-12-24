import { createHash } from "node:crypto";
import { mediaAssets, mediaFolders, type UserTx } from "@asr/db";
import { docs, sheets } from "@asr/db/schema";
import { and, asc, desc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { limitLabel, mediaFileUrl, UPLOAD_LIMITS, type FileStorage } from "./file-storage";
import { blockedFileReason, isPublicMime } from "./file-types";
import { storageLimitMessage, UserFacingError } from "./errors";
import { withPublicLinks } from "./library-public-links";
import { childFolders, folderTrail, isLibraryDocMime, LIBRARY_DOC_MAX_BYTES, LIBRARY_DOC_MIMES, type LibraryDocMime, type LibraryFile, type LibraryFolder, type LibraryPickKind } from "./library-client";

export * from "./library-client";

/**
 * The Library (docs/ONBOARDING-REVAMP.md §4): one drive per client account. Folders are `media_folders` (top-level
 * rows are the tabs); files are `media_assets` with a `folder_id`. Everything runs as the signed-in person: RLS
 * (app.library_can) decides who may see and change what, and the database guards the agency's fixed folders.
 */

export const LIBRARY_BUCKET = "library";

const pgCode = (error: unknown) => (error as { cause?: { code?: string }; code?: string }).cause?.code ?? (error as { code?: string }).code;
const pgMessage = (error: unknown) => String((error as { cause?: { message?: string } }).cause?.message ?? (error as Error).message ?? "");

/** Turns the database's refusals into messages people can act on. */
async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    const full = storageLimitMessage(error);
    if (full) throw new UserFacingError(full);
    const code = pgCode(error);
    const msg = pgMessage(error);
    if (code === "23505") throw new UserFacingError("There's already a folder with that name here.");
    if (code === "42501" || code === "23503" || code === "23514" || code === "22023") {
      const clean = msg.replace(/^[a-z]/, (c) => c.toUpperCase());
      throw new UserFacingError(/permission denied|row-level security/i.test(clean) ? "You can't change that in this Library." : `${clean}.`);
    }
    throw error;
  }
}

const folderName = z
  .string()
  .trim()
  .min(1, "Give the folder a name")
  .max(80, "Folder names can be up to 80 characters")
  .refine((n) => !n.includes("/"), "Folder names can't contain /");

const toFolder = (r: typeof mediaFolders.$inferSelect): LibraryFolder => ({ id: r.id, parentId: r.parentId, name: r.name, systemKey: r.systemKey, funnelId: r.funnelId, position: r.position, hidden: r.hidden });

/** Every folder of the account (one query; the tree is built in the browser). */
export async function listLibraryFolders(tx: UserTx, subAccountId: string): Promise<LibraryFolder[]> {
  const rows = await tx.select().from(mediaFolders).where(eq(mediaFolders.subAccountId, subAccountId)).orderBy(asc(mediaFolders.position), asc(mediaFolders.name));
  return rows.map(toFolder);
}

export function toLibraryFile(r: typeof mediaAssets.$inferSelect): LibraryFile {
  return {
    id: r.id,
    name: r.name,
    category: r.folder,
    folderId: r.folderId,
    bucket: r.bucket === "library" ? "library" : "media",
    storage: r.storage === "r2" ? "r2" : "supabase",
    path: r.path,
    url: r.bucket === "library" ? null : mediaFileUrl(r),
    mime: r.mime,
    sizeBytes: r.sizeBytes,
    width: r.width,
    height: r.height,
    generated: r.generated,
    archived: !!r.deletedAt,
    createdBy: r.createdBy,
    createdAt: r.createdAt.toISOString(),
    copies: r.variants ?? null,
    ...(r.previewAt ? { hasPreview: true } : {}),
  };
}

/** How many files the Library shows at a time ("Load more" asks for the next ones). */
export const LIBRARY_PAGE_SIZE = 100;

/** One page of a folder's files and where the next page starts (null: no more). */
export type LibraryFilesPage = { files: LibraryFile[]; next: string | null };

// A page cursor: the last file's created_at (as Postgres writes it, to the microsecond) and id, so pages don't shift
// when files are added. Opaque to the browser (base64url).
const cursorRe = /^(\d{4}-\d{2}-\d{2}[ T][\d:.]+(?:[+-]\d{2}(?::?\d{2})?|Z))\|([0-9a-f-]{36})$/;
const readCursor = (c: string) => cursorRe.exec(Buffer.from(c, "base64url").toString("utf8"));

/**
 * Files in one folder (`null`: Unfiled), newest first; or the archived ones of the whole account. `before` is the
 * `next` of the page before. Served by media_assets_live_folder_idx (sub_account_id, folder_id, created_at, id).
 */
export async function listLibraryFilesPage(
  tx: UserTx,
  subAccountId: string,
  opts: { folderId: string | null; archived?: boolean; before?: string | null; limit?: number },
): Promise<LibraryFilesPage> {
  const limit = Math.min(Math.max(opts.limit ?? LIBRARY_PAGE_SIZE, 1), 1000);
  const where = [eq(mediaAssets.subAccountId, subAccountId)];
  if (opts.archived) where.push(isNotNull(mediaAssets.deletedAt));
  else where.push(isNull(mediaAssets.deletedAt), opts.folderId ? eq(mediaAssets.folderId, opts.folderId) : isNull(mediaAssets.folderId));
  const cursor = opts.before ? readCursor(opts.before) : null;
  if (opts.before && !cursor) throw new UserFacingError("That page of files doesn't exist.");
  if (cursor) where.push(sql`(${mediaAssets.createdAt}, ${mediaAssets.id}) < (${cursor[1]}::timestamptz, ${cursor[2]}::uuid)`);
  const rows = await tx
    .select({ row: mediaAssets, at: sql<string>`${mediaAssets.createdAt}::text` })
    .from(mediaAssets)
    .where(and(...where))
    .orderBy(desc(mediaAssets.createdAt), desc(mediaAssets.id))
    .limit(limit + 1);
  const last = rows.length > limit ? rows[limit - 1] : undefined;
  return { files: await withPublicLinks(tx, subAccountId, rows.slice(0, limit).map((r) => toLibraryFile(r.row))), next: last ? Buffer.from(`${last.at}|${last.row.id}`).toString("base64url") : null };
}

/** Files in one folder (`null`: Unfiled), newest first, up to 1000; or the archived ones of the whole account. */
export async function listLibraryFiles(tx: UserTx, subAccountId: string, opts: { folderId: string | null; archived?: boolean }): Promise<LibraryFile[]> {
  return (await listLibraryFilesPage(tx, subAccountId, { ...opts, limit: 1000 })).files;
}

/**
 * Files for "Add from Library" (components/library-picker.tsx): live files in the public media bucket only (images
 * and videos have a public address that plays on published pages and the member portal; private documents don't),
 * of `kind`, newest first. `folderId`: one folder (`null`: Unfiled; `undefined`: every folder). `query` searches
 * names in every folder. Paged like {@link listLibraryFilesPage}. Runs as the person: RLS decides what they see.
 */
/**
 * The public address of one image or video in the account's Library, as "Add from Library" would put it in a media field
 * (live files in the public media bucket only, never private documents). Read as the person, so RLS applies.
 */
export async function libraryMediaUrl(tx: UserTx, subAccountId: string, fileId: string, kind: "image" | "video"): Promise<string> {
  const [row] = await tx
    .select()
    .from(mediaAssets)
    .where(and(eq(mediaAssets.subAccountId, subAccountId), eq(mediaAssets.id, fileId), isNull(mediaAssets.deletedAt), eq(mediaAssets.bucket, "media"), sql`${mediaAssets.mime} like ${`${kind}/%`}`));
  if (!row) throw new UserFacingError(`No ${kind} with that id in this account's Library (pick_library_media kind ${kind} lists them).`);
  const url = toLibraryFile(row).url;
  if (!url) throw new UserFacingError("That Library file has no public address, so it can't go in a lesson or page.");
  return url;
}

export async function pickLibraryMedia(
  tx: UserTx,
  subAccountId: string,
  opts: { kind: LibraryPickKind; folderId?: string | null; query?: string; before?: string | null; limit?: number },
): Promise<LibraryFilesPage> {
  const limit = Math.min(Math.max(opts.limit ?? 60, 1), 200);
  const where = [eq(mediaAssets.subAccountId, subAccountId), isNull(mediaAssets.deletedAt)];
  // A lesson's downloads: any file, picked by id, but videos with a public address (checkLessonFiles); a link: any file;
  // every other kind: public media only.
  if (opts.kind === "download") where.push(sql`not (${mediaAssets.bucket} = 'media' and ${mediaAssets.mime} like 'video/%')`);
  else if (opts.kind !== "link") where.push(eq(mediaAssets.bucket, "media"));
  if (opts.kind === "image") where.push(sql`${mediaAssets.mime} like 'image/%'`);
  else if (opts.kind === "video") where.push(sql`${mediaAssets.mime} like 'video/%'`);
  else if (opts.kind === "media") where.push(sql`(${mediaAssets.mime} like 'image/%' or ${mediaAssets.mime} like 'video/%')`);
  const q = (opts.query ?? "").trim().slice(0, 100).replace(/[\\%_]/g, (c) => `\\${c}`);
  if (q) where.push(sql`${mediaAssets.name} ilike ${`%${q}%`}`);
  else if (opts.folderId !== undefined) where.push(opts.folderId ? eq(mediaAssets.folderId, opts.folderId) : isNull(mediaAssets.folderId));
  const cursor = opts.before ? readCursor(opts.before) : null;
  if (opts.before && !cursor) throw new UserFacingError("That page of files doesn't exist.");
  if (cursor) where.push(sql`(${mediaAssets.createdAt}, ${mediaAssets.id}) < (${cursor[1]}::timestamptz, ${cursor[2]}::uuid)`);
  const rows = await tx
    .select({ row: mediaAssets, at: sql<string>`${mediaAssets.createdAt}::text` })
    .from(mediaAssets)
    .where(and(...where))
    .orderBy(desc(mediaAssets.createdAt), desc(mediaAssets.id))
    .limit(limit + 1);
  const last = rows.length > limit ? rows[limit - 1] : undefined;
  return { files: await withPublicLinks(tx, subAccountId, rows.slice(0, limit).map((r) => toLibraryFile(r.row))), next: last ? Buffer.from(`${last.at}|${last.row.id}`).toString("base64url") : null };
}

/**
 * Files whose name, tags or type match the search, in every folder, newest first, up to 100. Each word (split on spaces)
 * must match on its own, and "-", "_" and "." count as the same separator in names and in the search, so "lesson video"
 * finds sample-lesson-video.mp4 and "video" or "png" find files by type. Nothing in the search is a wildcard.
 */
export async function searchLibraryFiles(tx: UserTx, subAccountId: string, query: string): Promise<LibraryFile[]> {
  const like = (v: string) => `%${v.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const q = query.trim().slice(0, 100);
  const words = [...new Set(q.toLowerCase().split(/\s+/).filter((w) => /[^-_.]/.test(w)))].slice(0, 8);
  if (!words.length) return [];
  const wordMatch = (w: string) => sql`(
    regexp_replace(${mediaAssets.name}, '[-_.]+', ' ', 'g') ilike ${like(w.replace(/[-_.]+/g, " "))}
    or ${mediaAssets.mime} ilike ${like(w)}
    or exists (select 1 from unnest(${mediaAssets.tags}) t where t ilike ${like(w)}))`;
  const rows = await tx
    .select()
    .from(mediaAssets)
    .where(
      and(
        eq(mediaAssets.subAccountId, subAccountId),
        isNull(mediaAssets.deletedAt),
        or(sql`${mediaAssets.name} ilike ${like(q)}`, and(...words.map(wordMatch))),
      ),
    )
    .orderBy(desc(mediaAssets.createdAt), desc(mediaAssets.id))
    .limit(100);
  return withPublicLinks(tx, subAccountId, rows.map(toLibraryFile));
}

/**
 * How many live files, docs and sheets sit in no folder (the Unfiled tab shows only while there are some). One query;
 * row-level security leaves out docs and sheets for people without Docs.
 */
export async function countUnfiled(tx: UserTx, subAccountId: string): Promise<number> {
  const [row] = await tx.execute<{ n: number }>(sql`select
    (select count(*) from ${mediaAssets} where ${mediaAssets.subAccountId} = ${subAccountId} and ${mediaAssets.folderId} is null and ${mediaAssets.deletedAt} is null)
    + (select count(*) from ${docs} where ${docs.subAccountId} = ${subAccountId} and ${docs.folderId} is null and ${docs.archivedAt} is null)
    + (select count(*) from ${sheets} where ${sheets.subAccountId} = ${subAccountId} and ${sheets.folderId} is null and ${sheets.archivedAt} is null) as n`);
  return Number(row?.n ?? 0);
}

export async function getLibraryFile(tx: UserTx, subAccountId: string, id: string): Promise<LibraryFile | null> {
  const [row] = await tx.select().from(mediaAssets).where(and(eq(mediaAssets.id, id), eq(mediaAssets.subAccountId, subAccountId))).limit(1);
  return row ? (await withPublicLinks(tx, subAccountId, [toLibraryFile(row)]))[0]! : null;
}

export async function createLibraryFolder(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, input: { parentId: string | null; name: string }): Promise<LibraryFolder> {
  const name = folderName.parse(input.name);
  const parentId = input.parentId ? z.string().uuid().parse(input.parentId) : null;
  const position = parentId ? 1000 : 2000;
  const [row] = await guarded(() =>
    tx.insert(mediaFolders).values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, parentId, name, position, createdBy: scope.userId }).returning(),
  );
  return toFolder(row!);
}

/** Rename, move (to another parent, or `null` for a top tab) or hide / show (agency people) a folder. */
export async function updateLibraryFolder(tx: UserTx, subAccountId: string, id: string, input: { name?: string; parentId?: string | null; hidden?: boolean }) {
  const set: Partial<typeof mediaFolders.$inferInsert> = {};
  if (input.name !== undefined) set.name = folderName.parse(input.name);
  if (input.parentId !== undefined) set.parentId = input.parentId ? z.string().uuid().parse(input.parentId) : null;
  if (input.hidden !== undefined) set.hidden = input.hidden;
  if (!Object.keys(set).length) return;
  const rows = await guarded(() =>
    tx.update(mediaFolders).set(set).where(and(eq(mediaFolders.id, id), eq(mediaFolders.subAccountId, subAccountId))).returning({ id: mediaFolders.id }),
  );
  if (!rows.length) throw new UserFacingError("That folder isn't in this Library.");
}

/** Deletes an empty custom folder (the database refuses fixed or non-empty ones). */
export async function deleteLibraryFolder(tx: UserTx, subAccountId: string, id: string) {
  const [folder] = await tx.select({ systemKey: mediaFolders.systemKey }).from(mediaFolders).where(and(eq(mediaFolders.id, id), eq(mediaFolders.subAccountId, subAccountId))).limit(1);
  if (!folder) throw new UserFacingError("That folder isn't in this Library.");
  if (folder.systemKey) throw new UserFacingError("This is one of the agency's fixed folders, so it can't be deleted.");
  const rows = await guarded(() => tx.delete(mediaFolders).where(and(eq(mediaFolders.id, id), eq(mediaFolders.subAccountId, subAccountId))).returning({ id: mediaFolders.id }));
  if (!rows.length) throw new UserFacingError("You can't delete that folder.");
}

/** Moves files into a folder (`null`: Unfiled). */
export async function moveLibraryFiles(tx: UserTx, subAccountId: string, ids: string[], folderId: string | null) {
  const list = z.array(z.string().uuid()).min(1).max(500).parse(ids);
  const rows = await guarded(() =>
    tx
      .update(mediaAssets)
      .set({ folderId: folderId ? z.string().uuid().parse(folderId) : null })
      .where(and(eq(mediaAssets.subAccountId, subAccountId), inArray(mediaAssets.id, list)))
      .returning({ id: mediaAssets.id }),
  );
  if (rows.length !== list.length) throw new UserFacingError("Some of those files couldn't be moved.");
}

export async function renameLibraryFile(tx: UserTx, subAccountId: string, id: string, name: string) {
  const clean = z.string().trim().min(1, "Give the file a name").max(200).parse(name);
  const rows = await guarded(() => tx.update(mediaAssets).set({ name: clean }).where(and(eq(mediaAssets.id, id), eq(mediaAssets.subAccountId, subAccountId))).returning({ id: mediaAssets.id }));
  if (!rows.length) throw new UserFacingError("You can't change that file.");
}

/**
 * A newer version of a private document: `newFileId`, a document just added to the same Library, becomes the contents of
 * `fileId`, which keeps its id, folder and links (so its public link opens the new version). The older version goes to
 * Archived (app.library_replace_file checks the person). The name stays unless the new file is of another type.
 */
export async function replaceLibraryFile(tx: UserTx, subAccountId: string, fileId: string, newFileId: string): Promise<LibraryFile> {
  const file = await getLibraryFile(tx, subAccountId, fileId);
  if (!file || !(await getLibraryFile(tx, subAccountId, newFileId))) throw new UserFacingError("That file isn't in this Library.");
  await guarded(() => tx.execute(sql`select app.library_replace_file(${fileId}::uuid, ${newFileId}::uuid)`));
  return (await getLibraryFile(tx, subAccountId, fileId))!;
}

/** The category a file put in this folder gets (so a logo uploaded into Logos is found by the logo pickers). */
export async function folderCategory(tx: UserTx, folderId: string | null): Promise<string> {
  if (!folderId) return "other";
  const [row] = await tx.execute<{ c: string }>(sql`select app.library_folder_category(${folderId}::uuid) as c`);
  return row?.c ?? "other";
}

// ── Paths ("05 Strategy and Copy/Landing page copy") ─────────────────────────────────────────────────────────────

/** As deep as a folder path goes. */
export const MAX_FOLDER_DEPTH = 20;

export function splitLibraryPath(path: string): string[] {
  return path
    .split("/")
    .map((p) => p.trim())
    .filter(Boolean);
}

/** The folder a path names (names compare case-insensitively), or null. An empty path is the root (null too). */
export function findLibraryFolder(folders: LibraryFolder[], path: string): LibraryFolder | null {
  let parentId: string | null = null;
  let hit: LibraryFolder | null = null;
  for (const part of splitLibraryPath(path)) {
    hit = childFolders(folders, parentId).find((f) => f.name.toLowerCase() === part.toLowerCase()) ?? null;
    if (!hit) return null;
    parentId = hit.id;
  }
  return hit;
}

/** The folder a path names, making the missing ones (as the person, so RLS applies). Returns null for an empty path. */
export async function ensureLibraryPath(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, path: string): Promise<LibraryFolder | null> {
  const parts = splitLibraryPath(path);
  if (parts.length > MAX_FOLDER_DEPTH) throw new UserFacingError(`Folder paths can be up to ${MAX_FOLDER_DEPTH} levels deep.`);
  const folders = await listLibraryFolders(tx, scope.subAccountId);
  let parentId: string | null = null;
  let hit: LibraryFolder | null = null;
  for (const part of parts) {
    hit = childFolders(folders, parentId).find((f) => f.name.toLowerCase() === part.toLowerCase()) ?? null;
    if (!hit) {
      hit = await createLibraryFolder(tx, scope, { parentId, name: part });
      folders.push(hit);
    }
    parentId = hit.id;
  }
  return hit;
}

/** "02 Client Assets/Logos" for each folder id. */
export function libraryPaths(folders: LibraryFolder[]): Map<string, string> {
  return new Map(folders.map((f) => [f.id, folderTrail(folders, f.id).map((x) => x.name).join("/")]));
}

// ── Documents (private "library" bucket) ─────────────────────────────────────────────────────────────────────────

/** A safe Storage path for a new document: "<account>/docs/<random>.<ext>". */
export function libraryDocPath(subAccountId: string, mime: LibraryDocMime) {
  return `${subAccountId}/docs/${crypto.randomUUID()}.${LIBRARY_DOC_MIMES[mime].ext}`;
}

/** Names of the entries in a ZIP file, from its central directory (enough to tell an Office file and spot macros). */
export function zipEntryNames(bytes: Uint8Array): string[] | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // End of central directory: signature 0x06054b50 within the last 64 KB + 22 bytes.
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return null;
  const count = view.getUint16(eocd + 10, true);
  let at = view.getUint32(eocd + 16, true);
  const names: string[] = [];
  const decoder = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== 0x02014b50) return null;
    const nameLen = view.getUint16(at + 28, true);
    const extraLen = view.getUint16(at + 30, true);
    const commentLen = view.getUint16(at + 32, true);
    names.push(decoder.decode(bytes.subarray(at + 46, at + 46 + nameLen)));
    at += 46 + nameLen + extraLen + commentLen;
  }
  return names;
}

const OFFICE_MAIN_PART: Partial<Record<LibraryDocMime, string>> = {
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "word/document.xml",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "ppt/presentation.xml",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xl/workbook.xml",
};

/**
 * Checks a document's bytes match its type: PDF "%PDF-", PPT the OLE header, DOCX / PPTX / XLSX a ZIP with
 * [Content_Types].xml and the right main part and no macros (vbaProject.bin). Returns an error message or null.
 */
export function checkLibraryDocument(bytes: Uint8Array, mime: string, maxBytes = LIBRARY_DOC_MAX_BYTES): string | null {
  if (!isLibraryDocMime(mime)) return "Use a PDF, Word (DOCX), PowerPoint (PPTX or PPT) or Excel (XLSX) file.";
  if (bytes.length === 0) return "That file is empty.";
  if (bytes.length > maxBytes) return `Documents can be up to ${Math.round(maxBytes / (1024 * 1024))} MB.`;
  const head = (n: number) => Array.from(bytes.subarray(0, n));
  if (mime === "application/pdf") return new TextDecoder().decode(bytes.subarray(0, 5)) === "%PDF-" ? null : "That file isn't a readable PDF.";
  if (mime === "application/vnd.ms-powerpoint") {
    return head(8).join(",") === [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].join(",") ? null : "That file isn't a readable PowerPoint (PPT) file.";
  }
  if (head(4).join(",") !== [0x50, 0x4b, 0x03, 0x04].join(",")) return `That file isn't a readable ${LIBRARY_DOC_MIMES[mime].label} file.`;
  const names = zipEntryNames(bytes);
  if (!names || !names.includes("[Content_Types].xml") || !names.includes(OFFICE_MAIN_PART[mime]!)) return `That file isn't a readable ${LIBRARY_DOC_MIMES[mime].label} file.`;
  if (names.some((n) => /vbaProject\.bin$/i.test(n) || /^(word|ppt|xl)\/activeX\//i.test(n))) return "Files with macros can't be added. Save it without macros (DOCX, PPTX or XLSX) and try again.";
  return null;
}

/** A document's type from its bytes (and, for the old PPT format, its name), or null. */
export function sniffLibraryDocument(bytes: Uint8Array, fileName = ""): LibraryDocMime | null {
  if (new TextDecoder().decode(bytes.subarray(0, 5)) === "%PDF-") return "application/pdf";
  if (Array.from(bytes.subarray(0, 8)).join(",") === [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1].join(",")) return /\.ppt$/i.test(fileName) ? "application/vnd.ms-powerpoint" : null;
  if (Array.from(bytes.subarray(0, 4)).join(",") !== [0x50, 0x4b, 0x03, 0x04].join(",")) return null;
  const names = zipEntryNames(bytes) ?? [];
  const hit = (Object.entries(OFFICE_MAIN_PART) as [LibraryDocMime, string][]).find(([, part]) => names.includes(part));
  return hit ? hit[0] : null;
}

/** A content-named path for a document added through MCP (the same file twice is the same item). */
export function libraryImportPath(subAccountId: string, bytes: Uint8Array, mime: LibraryDocMime) {
  return `${subAccountId}/docs/${createHash("sha256").update(bytes).digest("hex").slice(0, 40)}.${LIBRARY_DOC_MIMES[mime].ext}`;
}

export const libraryDocInput = z.object({
  path: z.string().min(40).max(300),
  name: z.string().trim().min(1).max(200),
  mime: z.string().refine(isLibraryDocMime, "Use a PDF, Word, PowerPoint or Excel file."),
  sizeBytes: z.number().int().min(1).max(UPLOAD_LIMITS.r2),
  folderId: z.string().uuid().nullable(),
  tags: z.array(z.string()).max(20).default([]),
  /** Where the file was stored (docs/R2.md). */
  storage: z.enum(["supabase", "r2"]).default("supabase"),
});

/** Records a document uploaded to the private bucket (after its bytes were checked). */
export async function registerLibraryDocument(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, input: z.input<typeof libraryDocInput>): Promise<string> {
  const d = libraryDocInput.parse(input);
  if (!d.path.startsWith(`${scope.subAccountId}/docs/`) || d.path.includes("..")) throw new UserFacingError("That file isn't in this account's Library.");
  if (d.sizeBytes > UPLOAD_LIMITS[d.storage as FileStorage]) throw new UserFacingError(`Files can be up to ${limitLabel(UPLOAD_LIMITS[d.storage as FileStorage])}.`);
  const category = await folderCategory(tx, d.folderId);
  const [row] = await guarded(() =>
    tx
      .insert(mediaAssets)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, folder: category as "other", folderId: d.folderId, name: d.name, bucket: LIBRARY_BUCKET, storage: d.storage, path: d.path, mime: d.mime, sizeBytes: d.sizeBytes, tags: d.tags, createdBy: scope.userId })
      .returning({ id: mediaAssets.id }),
  );
  return row!.id;
}

const storedFileInput = z.object({
  path: z.string().min(40).max(500),
  name: z.string().trim().min(1).max(200),
  mime: z.string().min(3).max(150),
  sizeBytes: z.number().int().min(1).max(UPLOAD_LIMITS.r2),
  storage: z.enum(["supabase", "r2"]),
  folderId: z.string().uuid().nullable(),
  /** The file's category (pickers and generators use it); left out, the one its folder collects. */
  category: z.string().max(40).nullable().optional(),
  width: z.number().int().positive().max(1_000_000).nullable().optional(),
  height: z.number().int().positive().max(1_000_000).nullable().optional(),
  tags: z.array(z.string().max(100)).max(20).default([]),
  funnelId: z.string().uuid().nullable().optional(),
});

/**
 * Records a file of any kind that's stored and checked (lib/uploads.ts, MCP imports) in the Library, as the person
 * (RLS). Types a browser shows from a public address are in the public bucket; everything else in the private one.
 */
export async function registerStoredFile(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, input: z.input<typeof storedFileInput>): Promise<LibraryFile> {
  const d = storedFileInput.parse(input);
  if (!d.path.startsWith(`${scope.subAccountId}/`) || d.path.includes("..")) throw new UserFacingError("That file isn't in this account's Library.");
  const blocked = blockedFileReason(d.name);
  if (blocked) throw new UserFacingError(blocked);
  if (d.sizeBytes > UPLOAD_LIMITS[d.storage]) throw new UserFacingError(`Files can be up to ${limitLabel(UPLOAD_LIMITS[d.storage])}.`);
  const category = d.category || (await folderCategory(tx, d.folderId));
  try {
    const [row] = await tx
      .insert(mediaAssets)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, folder: category as "other", folderId: d.folderId, funnelId: d.funnelId ?? null, name: d.name, bucket: isPublicMime(d.mime) ? "media" : LIBRARY_BUCKET, storage: d.storage, path: d.path, mime: d.mime, sizeBytes: d.sizeBytes, width: d.width ?? null, height: d.height ?? null, tags: d.tags, createdBy: scope.userId })
      .returning();
    return toLibraryFile(row!);
  } catch (error) {
    const full = storageLimitMessage(error);
    if (full) throw new UserFacingError(full);
    if (pgCode(error) === "42501") throw new UserFacingError("You can't add files to this Library.");
    if (pgCode(error) === "23503") throw new UserFacingError("That folder isn't in this Library any more.");
    throw error;
  }
}

/** A live file of this name and size already in the folder (`undefined`: anywhere in the Library), or null: uploading a folder again skips it. */
export async function findSameFile(tx: UserTx, subAccountId: string, input: { folderId?: string | null; name: string; sizeBytes: number }): Promise<LibraryFile | null> {
  const where = [eq(mediaAssets.subAccountId, subAccountId), isNull(mediaAssets.deletedAt), eq(mediaAssets.name, input.name), eq(mediaAssets.sizeBytes, input.sizeBytes)];
  if (input.folderId !== undefined) where.push(input.folderId ? eq(mediaAssets.folderId, input.folderId) : isNull(mediaAssets.folderId));
  const [row] = await tx.select().from(mediaAssets).where(and(...where)).orderBy(desc(mediaAssets.createdAt)).limit(1);
  return row ? toLibraryFile(row) : null;
}

/**
 * The Library folders for a folder someone uploads: `paths` are the folders' names from the top one down ("Ads/June"),
 * under `parentId`. Folders already there (by name) are used, missing ones made, as the person. Returns path → id.
 */
export async function ensureLibraryTree(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, parentId: string | null, paths: string[]): Promise<Record<string, string>> {
  if (paths.length > 2000) throw new UserFacingError("That's more than 2,000 folders. Upload it in a few parts.");
  const folders = await listLibraryFolders(tx, scope.subAccountId);
  if (parentId && !folders.some((f) => f.id === parentId)) throw new UserFacingError("That folder isn't in this Library.");
  const byKey = new Map(folders.map((f) => [`${f.parentId ?? ""}/${f.name.toLowerCase()}`, f.id]));
  const out: Record<string, string> = {};
  for (const path of [...new Set(paths)].sort((a, b) => a.length - b.length)) {
    const parts = splitLibraryPath(path);
    if (parts.length > MAX_FOLDER_DEPTH) throw new UserFacingError(`Folders can be up to ${MAX_FOLDER_DEPTH} levels deep.`);
    let at = parentId;
    for (const part of parts) {
      const name = cleanFolderName(part);
      const key = `${at ?? ""}/${name.toLowerCase()}`;
      let id = byKey.get(key);
      if (!id) {
        id = (await createLibraryFolder(tx, scope, { parentId: at, name })).id;
        byKey.set(key, id);
      }
      at = id;
    }
    if (at) out[path] = at;
  }
  return out;
}

/** A folder name from someone's computer, within the Library's rules. */
export const cleanFolderName = (name: string) => name.replace(/[/\u0000-\u001f\u007f]+/g, "-").trim().slice(0, 80).trim() || "Folder";

/** The folder that shows the onboarding answers (the agency template's "responses" tab), or null. */
export async function libraryResponsesFolder(tx: UserTx, subAccountId: string): Promise<string | null> {
  const [row] = await tx.execute<{ id: string | null }>(sql`select app.library_responses_folder(${subAccountId}::uuid) as id`);
  return row?.id ?? null;
}
