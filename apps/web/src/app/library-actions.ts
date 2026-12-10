"use server";

import {
  archiveMedia,
  checkLibraryDocument,
  createLibraryFolder,
  deleteLibraryFolder,
  getLibraryFile,
  LIBRARY_BUCKET,
  LIBRARY_DOC_MAX_BYTES,
  libraryDocMime,
  libraryDocPath,
  moveLibraryFiles,
  registerLibraryDocument,
  renameLibraryFile,
  updateLibraryFolder,
  UserFacingError,
  type LibraryFolder,
} from "@asr/core";
import { revalidatePath } from "next/cache";
import { runDataAction, type DataResult } from "@/lib/actions";
import { asUser, requireMediaLibrary } from "@/lib/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * The Library (docs/ONBOARDING-REVAMP.md §4): folders, moves and documents. Everything runs as the signed-in person:
 * RLS (app.library_can) and the database's fixed-folder rules decide; Storage is written with their own session.
 */

function refresh(sub: string) {
  revalidatePath(`/s/${sub}/media`);
  revalidatePath(`/s/${sub}/dashboard/library`);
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
 * Documents go straight from the browser to the private bucket on a one-time upload address made with the person's
 * session (Storage RLS checks they may add files here). finishDocUploadAction then checks the bytes and records it.
 */
export async function startDocUploadAction(sub: string, input: { name: string; mime: string; size: number }): Promise<DataResult<{ path: string; signedUrl: string; mime: string }>> {
  return runDataAction(async () => {
    await scope(sub);
    const mime = libraryDocMime(input.name, input.mime);
    if (!mime) throw new UserFacingError("Use an image, an MP4 / MOV video, or a PDF, Word (DOCX), PowerPoint (PPTX, PPT) or Excel (XLSX) file.");
    if (/\.(docm|pptm|xlsm|dotm|potm)$/i.test(input.name)) throw new UserFacingError("Files with macros can't be added. Save it without macros and try again.");
    if (!(input.size > 0) || input.size > LIBRARY_DOC_MAX_BYTES) throw new UserFacingError("Documents can be up to 50 MB.");
    const path = libraryDocPath(sub, mime);
    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase.storage.from(LIBRARY_BUCKET).createSignedUploadUrl(path);
    if (error || !data) {
      console.error("library upload url failed", error?.message);
      throw new UserFacingError("You can't add files here, or the upload couldn't start. Please try again.");
    }
    return { path, signedUrl: data.signedUrl, mime };
  }, "startLibraryDocUpload");
}

export async function finishDocUploadAction(sub: string, input: { path: string; name: string; mime: string; folderId: string | null }): Promise<DataResult<{ id: string }>> {
  return runDataAction(async () => {
    const s = await scope(sub);
    if (!input.path.startsWith(`${sub}/docs/`) || input.path.includes("..")) throw new UserFacingError("That file isn't in this account's Library.");
    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase.storage.from(LIBRARY_BUCKET).download(input.path);
    if (error || !data) throw new UserFacingError("The file didn't arrive. Please upload it again.");
    const bytes = new Uint8Array(await data.arrayBuffer());
    const problem = checkLibraryDocument(bytes, input.mime);
    if (problem) {
      await supabase.storage.from(LIBRARY_BUCKET).remove([input.path]);
      throw new UserFacingError(problem);
    }
    const id = await asUser((tx) => registerLibraryDocument(tx, s, { path: input.path, name: input.name.slice(0, 200) || "Document", mime: input.mime, sizeBytes: bytes.length, folderId: input.folderId }));
    refresh(sub);
    return { id };
  }, "finishLibraryDocUpload");
}

/** A link to open or download a file: the public address for images and videos, a 10-minute signed link for documents. */
export async function fileLinkAction(sub: string, id: string, download: boolean): Promise<DataResult<{ url: string }>> {
  return runDataAction(async () => {
    await scope(sub);
    const file = await asUser((tx) => getLibraryFile(tx, sub, id));
    if (!file) throw new UserFacingError("That file isn't in this Library.");
    if (file.bucket === "media" && !download) return { url: file.url! };
    const supabase = await createSupabaseServerClient();
    const bucket = file.bucket === "library" ? LIBRARY_BUCKET : "media";
    const { data, error } = await supabase.storage.from(bucket).createSignedUrl(file.path, 600, download ? { download: file.name } : undefined);
    if (error || !data) throw new UserFacingError("Couldn't open that file. Please try again.");
    return { url: data.signedUrl };
  }, "libraryFileLink");
}
