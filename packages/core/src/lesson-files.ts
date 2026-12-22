/**
 * Library files as lesson downloads (docs/COURSES.md "Library files as downloads").
 *
 * A lesson keeps a Library file by its id ({ name, file_id } in course_lessons.attachments), never by an address, so
 * the download keeps working when the file is renamed or moved to another folder, and never expires for members.
 *
 * - The team adds one only from its own account's Library: a new file id must be a live file of the lesson's account
 *   that the person's own read finds (RLS). Any kind of file: pictures show in the lesson, the rest are downloads.
 *   Not a video from the public bucket: its link would give away the public address, which members never see
 *   (docs/COURSES.md "Private lesson videos"); it goes in the lesson's video field.
 * - Members open it through the portal's download route: after the signed session, app.student_lesson_files (as
 *   app_service) checks the member's own read of the lesson (app.student_lesson, or a free preview), that the lesson
 *   lists the file and that it's still in the same account's Library; only then is a fresh 10-minute signed link made
 *   with the server's storage keys (CLAUDE.md "Files in Storage"). The link names the file as it's called now.
 * - A file deleted from the Library (archived, or gone) is left out in the portal and flagged in the course editor.
 */
import { courseLessons, mediaAssets, type UserTx } from "@asr/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import { UserFacingError } from "./errors";
import { isPublicMime } from "./file-types";
import type { FileStorage } from "./file-storage";
import { downloadFileName, isLibraryAttachment, isShownPicture, lessonFileLabel, type LessonAttachment, type StudentLessonFile } from "./lesson-images";
import { fileStore } from "./media-import";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** How long the link a member's download goes on to works (a fresh one on every click). */
export const LESSON_FILE_LINK_SECONDS = 600;

/** A Library file on a lesson as the team sees it: `deleted` when it's archived or no longer in the Library. */
export type LessonFileInfo = { id: string; name: string | null; mime: string | null; type: string | null; folderId: string | null; deleted: boolean };

/** The Library files these ids name, as the person (RLS), only in this account. Ids the person can't find come back deleted. */
export async function lessonFileInfo(tx: UserTx, subAccountId: string, ids: readonly string[]): Promise<Record<string, LessonFileInfo>> {
  const wanted = [...new Set(ids.filter((id) => UUID.test(id)).map((id) => id.toLowerCase()))];
  const out: Record<string, LessonFileInfo> = {};
  if (!wanted.length) return out;
  const rows = await tx
    .select({ id: mediaAssets.id, name: mediaAssets.name, mime: mediaAssets.mime, folderId: mediaAssets.folderId, deletedAt: mediaAssets.deletedAt })
    .from(mediaAssets)
    .where(and(eq(mediaAssets.subAccountId, subAccountId), inArray(mediaAssets.id, wanted)));
  for (const id of wanted) {
    const r = rows.find((x) => x.id === id);
    out[id] = r ? { id, name: r.name, mime: r.mime, type: lessonFileLabel(r.mime, r.name), folderId: r.folderId, deleted: !!r.deletedAt } : { id, name: null, mime: null, type: null, deleted: true, folderId: null };
  }
  return out;
}

/** The Library file ids a set of attachments names. */
export const attachmentFileIds = (attachments: readonly LessonAttachment[] | null | undefined) => (attachments ?? []).filter(isLibraryAttachment).map((a) => a.file_id.toLowerCase());

/**
 * Checks the Library files newly added to a lesson (ones it already had stay, even once deleted, so the team can still
 * save the lesson and replace them): each must be a live file of this account the person can read. Never another
 * account's file, even one the person can also open, nor a video that has a public address.
 */
export async function checkLessonFiles(tx: UserTx, subAccountId: string, lessonId: string, attachments: readonly LessonAttachment[]): Promise<void> {
  const ids = attachmentFileIds(attachments);
  if (!ids.length) return;
  const [stored] = await tx.select({ attachments: courseLessons.attachments }).from(courseLessons).where(and(eq(courseLessons.subAccountId, subAccountId), eq(courseLessons.id, lessonId)));
  const had = new Set(attachmentFileIds(stored?.attachments as LessonAttachment[] | undefined));
  const added = ids.filter((id) => !had.has(id));
  if (!added.length) return;
  const info = await lessonFileInfo(tx, subAccountId, added);
  for (const id of added) {
    const f = info[id];
    if (!f || f.deleted || !f.mime) throw new UserFacingError("That Library file isn't in this client account's Library (or was deleted). Pick a file from this account's Library.");
    if (f.mime.startsWith("video/") && isPublicMime(f.mime)) throw new UserFacingError(`"${f.name}" can't be a download: add videos in the lesson's video field, where they play privately.`);
  }
}

/** A lesson's live Library file as the download route uses it (app.student_lesson_files). */
export type StudentLessonFileRow = StudentLessonFile & { bucket: "media" | "library"; storage: FileStorage; path: string };

/**
 * The live Library files a lesson lists, by id, for the member's own read of the lesson (an open lesson of a course
 * they have, or a free preview). Null when the member can't open the lesson. Runs as app_service after the signed
 * session (`portalTx`).
 */
export async function studentLessonFiles(tx: UserTx, subAccountId: string, contactId: string, lessonId: string): Promise<Record<string, StudentLessonFileRow> | null> {
  if (!UUID.test(subAccountId) || !UUID.test(contactId) || !UUID.test(lessonId)) return null;
  const [row] = await tx.execute<{ f: Record<string, { name: string; mime: string; bucket: string; storage: string; path: string }> | null }>(
    sql`select app.student_lesson_files(${subAccountId}::uuid, ${contactId}::uuid, ${lessonId}::uuid) as f`,
  );
  if (!row?.f) return null;
  const out: Record<string, StudentLessonFileRow> = {};
  for (const [id, f] of Object.entries(row.f)) {
    out[id] = { name: f.name, mime: f.mime, bucket: f.bucket === "library" ? "library" : "media", storage: f.storage === "r2" ? "r2" : "supabase", path: f.path };
  }
  return out;
}

/** Only what the lesson page needs about each file (never its storage path). */
export const lessonFilesForPage = (files: Record<string, StudentLessonFileRow> | null): Record<string, StudentLessonFile> =>
  Object.fromEntries(Object.entries(files ?? {}).map(([id, f]) => [id, { name: f.name, mime: f.mime }]));

type SignStore = (kind: "media" | "library", storage: FileStorage) => { signedUrl(path: string, seconds: number, download?: string): Promise<string> };

/** Storage with the server's keys (R2's, or Supabase's secret key). */
const serverStore: SignStore = (kind, storage) =>
  // E2E_FORM_FILES_KEY: the e2e run's fake Storage only (apps/e2e/servers/env.ts), as in form-files.ts; never set in production.
  fileStore(kind, storage, { ...process.env, SUPABASE_SECRET_KEY: process.env.SUPABASE_SECRET_KEY || process.env.E2E_FORM_FILES_KEY });

/**
 * A fresh short-lived link to a lesson's Library file: documents download under the file's current name (with its
 * extension); pictures open in place. Only for a file app.student_lesson_files returned for the member.
 */
export async function lessonFileLink(file: StudentLessonFileRow, store: SignStore = serverStore): Promise<string> {
  const image = isShownPicture(file.mime);
  return store(file.bucket, file.storage).signedUrl(file.path, LESSON_FILE_LINK_SECONDS, image ? undefined : downloadFileName(file.name, file.mime));
}

/** The lesson's downloads as tools and the course editor describe them: links, and Library files with their state now. */
export type LessonDownloadOut =
  | { kind: "link"; name: string; url: string }
  | { kind: "library"; name: string; libraryFileId: string; fileName: string | null; type: string | null; mime: string | null; status: "ok" | "deleted"; warning?: string };

export function describeLessonDownloads(attachments: readonly LessonAttachment[] | null | undefined, info: Record<string, LessonFileInfo>): LessonDownloadOut[] {
  return (attachments ?? []).map((a) => {
    if (!isLibraryAttachment(a)) return { kind: "link", name: a.name, url: a.url };
    const f = info[a.file_id.toLowerCase()];
    const deleted = !f || f.deleted;
    return {
      kind: "library",
      name: a.name || f?.name || "",
      libraryFileId: a.file_id,
      fileName: f?.name ?? null,
      type: f?.type ?? null,
      mime: f?.mime ?? null,
      status: deleted ? "deleted" : "ok",
      ...(deleted ? { warning: "File deleted from Library: members don't see it. Replace or remove it." } : {}),
    };
  });
}

