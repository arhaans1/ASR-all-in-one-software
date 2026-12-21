"use server";

import {
  archiveMedia,
  checkLibraryDocument,
  createLibraryFolder,
  deleteLibraryFolder,
  getLibraryFile,
  libraryDocMime,
  libraryStorage,
  limitLabel,
  LIBRARY_DOC_MIMES,
  libraryDocPath,
  libraryShortCode,
  moveLibraryFiles,
  registerLibraryDocument,
  syncOnboardingFiles,
  renameLibraryFile,
  updateLibraryFolder,
  UPLOAD_LIMITS,
  UserFacingError,
  type FileStorage,
  type LibraryFolder,
} from "@asr/core";
import { revalidatePath } from "next/cache";
import { runDataAction, type DataResult } from "@/lib/actions";
import { readFile, removeFile, signedFileLink, startDirectUpload, type DirectUpload } from "@/lib/library-storage";
import { asUser, requireMediaLibrary } from "@/lib/session";

/**
 * The Library (docs/ONBOARDING-REVAMP.md §4): folders, moves and documents. Everything runs as the signed-in person:
 * RLS (app.library_can) and the database's fixed-folder rules decide. Files go to Cloudflare R2 when it's set up, else
 * Supabase Storage with their own session (lib/library-storage.ts, docs/R2.md).
 */

function refresh(sub: string) {
  revalidatePath(`/s/${sub}/media`);
}

/** A logo, photo or testimonial added or moved into its Library folder ticks its onboarding step (docs/ONBOARDING-REVAMP.md "Files from the Library"). */
async function syncOnboarding(sub: string) {
  const { ticked, unlocked } = await asUser((tx) => syncOnboardingFiles(tx, sub)).catch(() => ({ ticked: [] as string[], unlocked: false }));
  if (ticked.length) revalidatePath(`/s/${sub}/dashboard`, "layout");
  if (unlocked) revalidatePath(`/s/${sub}`, "layout");
}

async function scope(sub: string) {
  const ctx = await requireMediaLibrary(sub);
  return { agencyId: ctx.agency.id, subAccountId: sub, userId: ctx.userId };
}

export async function createFolderAction(sub: string, input: { parentId: string | null; name: string }): Promise<DataResult<LibraryFolder>> {
  return runDataAction(async () => {
    const s = await scope(sub);
    const folder = await asUser((tx) => createLibraryFolder(tx, s, input));
    refresh(sub);
    return folder;
  }, "createLibraryFolder");
}

export async function updateFolderAction(sub: string, id: string, input: { name?: string; parentId?: string | null; hidden?: boolean }): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await scope(sub);
    await asUser((tx) => updateLibraryFolder(tx, sub, id, input));
    refresh(sub);
    if (input.parentId !== undefined || input.name !== undefined) await syncOnboarding(sub);
    return null;
  }, "updateLibraryFolder");
}

export async function deleteFolderAction(sub: string, id: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await scope(sub);
    await asUser((tx) => deleteLibraryFolder(tx, sub, id));
    refresh(sub);
    return null;
  }, "deleteLibraryFolder");
}

export async function moveFilesAction(sub: string, ids: string[], folderId: string | null): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await scope(sub);
    await asUser((tx) => moveLibraryFiles(tx, sub, ids, folderId));
    refresh(sub);
    await syncOnboarding(sub);
    return null;
  }, "moveLibraryFiles");
}

export async function renameFileAction(sub: string, id: string, name: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await scope(sub);
    await asUser((tx) => renameLibraryFile(tx, sub, id, name));
    refresh(sub);
    return null;
  }, "renameLibraryFile");
}

/** Delete = archive (an Archived view brings it back; nothing is removed). */
export async function archiveFileAction(sub: string, id: string, archived: boolean): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await scope(sub);
    await asUser((tx) => archiveMedia(tx, sub, id, archived));
    refresh(sub);
    return null;
  }, "archiveLibraryFile");
}

/**
 * Documents go straight from the browser to the private bucket on a one-time upload address (R2 after checking the
 * person may add files here, or Supabase Storage with their session). finishDocUploadAction then checks the bytes and
 * records it.
 */
export async function startDocUploadAction(sub: string, input: { name: string; mime: string; size: number }): Promise<DataResult<DirectUpload & { mime: string }>> {
  return runDataAction(async () => {
    await scope(sub);
    const mime = libraryDocMime(input.name, input.mime);
    if (!mime) throw new UserFacingError("Use an image, an MP4 / MOV video, or a PDF, Word (DOCX), PowerPoint (PPTX, PPT) or Excel (XLSX) file.");
    if (/\.(docm|pptm|xlsm|dotm|potm)$/i.test(input.name)) throw new UserFacingError("Files with macros can't be added. Save it without macros and try again.");
    const max = UPLOAD_LIMITS[libraryStorage()].document;
    if (!(input.size > 0) || input.size > max) throw new UserFacingError(`Documents can be up to ${limitLabel(max)}.`);
    const path = libraryDocPath(sub, mime);
    return { ...(await startDirectUpload(sub, "library", path, mime)), mime };
  }, "startLibraryDocUpload");
}

export async function finishDocUploadAction(sub: string, input: { path: string; name: string; mime: string; folderId: string | null; storage?: FileStorage }): Promise<DataResult<{ id: string }>> {
  return runDataAction(async () => {
    const s = await scope(sub);
    if (!input.path.startsWith(`${sub}/docs/`) || input.path.includes("..")) throw new UserFacingError("That file isn't in this account's Library.");
    if (!(input.mime in LIBRARY_DOC_MIMES)) throw new UserFacingError("Use a PDF, Word (DOCX), PowerPoint (PPTX, PPT) or Excel (XLSX) file.");
    const storage: FileStorage = input.storage === "r2" ? "r2" : "supabase";
    const max = UPLOAD_LIMITS[storage].document;
    const bytes = await readFile("library", storage, input.path, max);
    if (!bytes) {
      await removeFile("library", storage, input.path);
      throw new UserFacingError(`The file didn't arrive, or it's over ${limitLabel(max)}. Please upload it again.`);
    }
    const problem = checkLibraryDocument(bytes, input.mime, max);
    if (problem) {
      await removeFile("library", storage, input.path);
      throw new UserFacingError(problem);
    }
    const id = await asUser((tx) => registerLibraryDocument(tx, s, { path: input.path, storage, name: input.name.slice(0, 200) || "Document", mime: input.mime, sizeBytes: bytes.length, folderId: input.folderId })).catch(async (error) => {
      if (storage === "r2") await removeFile("library", storage, input.path);
      throw error;
    });
    refresh(sub);
    await syncOnboarding(sub);
    return { id };
  }, "finishLibraryDocUpload");
}

/**
 * The short link of a file (docs/ONBOARDING-REVAMP.md §4 "Short links"): its code, made now as the person (row-level
 * security) if it has none. The page adds its own address, so a white-label domain gives links on that domain.
 */
export async function shortLinkAction(sub: string, id: string): Promise<DataResult<{ code: string }>> {
  return runDataAction(async () => {
    const s = await scope(sub);
    const code = await asUser((tx) => libraryShortCode(tx, sub, id, s.userId));
    if (!code) throw new UserFacingError("That file isn't in this Library.");
    return { code };
  }, "libraryShortLink");
}

/** A link to open or download a file: the public address for images and videos, a 10-minute signed link for documents. */
export async function fileLinkAction(sub: string, id: string, download: boolean): Promise<DataResult<{ url: string }>> {
  return runDataAction(async () => {
    await scope(sub);
    const file = await asUser((tx) => getLibraryFile(tx, sub, id));
    if (!file) throw new UserFacingError("That file isn't in this Library.");
    if (file.bucket === "media" && !download) return { url: file.url! };
    return { url: await signedFileLink(file.bucket, file.storage, file.path, 600, download ? file.name : undefined) };
  }, "libraryFileLink");
}
