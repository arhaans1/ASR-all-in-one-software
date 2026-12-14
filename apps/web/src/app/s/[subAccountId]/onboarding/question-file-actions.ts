"use server";

import {
  checkIntakeQuestionUpload,
  checkLibraryDocument,
  completeOnboarding,
  dimensions,
  intakeQuestionFileLocation,
  libraryDocMime,
  libraryDocPath,
  libraryStorage,
  limitLabel,
  MEDIA_VIDEO_MIME,
  mediaUploadPath,
  registerIntakeQuestionFile,
  removeIntakeQuestionFile,
  UPLOAD_LIMITS,
  UserFacingError,
  type FileStorage,
  type IntakeQuestionFile,
} from "@asr/core";
import { revalidatePath } from "next/cache";
import { runDataAction, type DataResult } from "@/lib/actions";
import { checkDirectUpload, putServerFile, readFile, removeFile, signedFileLink, startDirectUpload, type DirectUpload } from "@/lib/library-storage";
import { asUser, requireModule } from "@/lib/session";

/**
 * Files on the agency's own file questions in the onboarding form (docs/ONBOARDING-REVAMP.md "Onboarding form: file
 * questions and conditions"). Images go through the server (checked as images); videos and documents straight from the
 * browser on a one-time upload address (R2 after these checks, or Supabase Storage with the person's session), then
 * their type and size (documents: their bytes) are checked before the Library row is added as the person (RLS).
 */
export type QuestionFileResult = { file: IntakeQuestionFile; ticked: string[]; completion: number };

async function scopeFor(sub: string) {
  const ctx = await requireModule(sub, "onboarding");
  return { agencyId: ctx.agency.id, subAccountId: sub, userId: ctx.userId };
}

async function after(sub: string, res: QuestionFileResult) {
  if (!res.ticked.length) return res;
  revalidatePath(`/s/${sub}/dashboard`, "layout");
  const done = await asUser((tx) => completeOnboarding(tx, sub));
  if (done.unlocked) revalidatePath(`/s/${sub}`, "layout");
  return res;
}

/** An image for a file question. */
export async function uploadQuestionImageAction(sub: string, form: FormData): Promise<DataResult<QuestionFileResult>> {
  return runDataAction(async () => {
    const scope = await scopeFor(sub);
    const file = form.get("file");
    if (!(file instanceof File) || !file.size) throw new UserFacingError("Choose a file.");
    const where = await asUser((tx) => checkIntakeQuestionUpload(tx, sub, { section: form.get("section"), field: form.get("field"), mime: file.type, sizeBytes: file.size }));
    if (where.cls !== "image") throw new UserFacingError("Videos and documents upload straight from your browser. Please try again.");
    if (file.size > 10 * 1024 * 1024) throw new UserFacingError("Images can be up to 10 MB here.");
    const bytes = Buffer.from(await file.arrayBuffer());
    const size = await dimensions(bytes).catch(() => null);
    if (!size?.width) throw new UserFacingError("That file isn't a readable image.");
    const path = mediaUploadPath(sub, "other", file.name);
    const storage = await putServerFile(sub, "media", path, new Uint8Array(bytes), file.type);
    const res = await asUser((tx) => registerIntakeQuestionFile(tx, scope, { section: where.section, field: where.field, path, storage, name: file.name, mime: file.type, sizeBytes: file.size, width: size.width, height: size.height })).catch(async (error) => {
      if (storage === "r2") await removeFile("media", storage, path);
      throw error;
    });
    return after(sub, res);
  }, "uploadQuestionImage");
}

/** A one-time upload address for a video or document on a file question. */
export async function startQuestionUploadAction(sub: string, input: { section: string; field: string; name: string; mime: string; size: number }): Promise<DataResult<DirectUpload & { mime: string }>> {
  return runDataAction(async () => {
    await scopeFor(sub);
    const docMime = libraryDocMime(input.name, input.mime);
    const mime = (MEDIA_VIDEO_MIME as readonly string[]).includes(input.mime) ? input.mime : docMime;
    if (!mime) throw new UserFacingError("Use an image, an MP4 / MOV video, or a PDF, Word (DOCX), PowerPoint (PPTX, PPT) or Excel (XLSX) file.");
    if (/\.(docm|pptm|xlsm|dotm|potm)$/i.test(input.name)) throw new UserFacingError("Files with macros can't be added. Save it without macros and try again.");
    const where = await asUser((tx) => checkIntakeQuestionUpload(tx, sub, { section: input.section, field: input.field, mime, sizeBytes: input.size, storage: libraryStorage() }));
    if (where.cls === "image") throw new UserFacingError("Images upload with the other button.");
    if (where.cls === "video") return { ...(await startDirectUpload(sub, "media", mediaUploadPath(sub, "other", mime === "video/quicktime" ? "video.mov" : "video.mp4"), mime)), mime };
    return { ...(await startDirectUpload(sub, "library", libraryDocPath(sub, docMime!), mime)), mime };
  }, "startQuestionUpload");
}

/** Checks the uploaded video or document and puts it on the question. */
export async function finishQuestionUploadAction(sub: string, input: { section: string; field: string; path: string; name: string; mime: string; size: number; storage?: FileStorage }): Promise<DataResult<QuestionFileResult>> {
  return runDataAction(async () => {
    const scope = await scopeFor(sub);
    if (!input.path.startsWith(`${sub}/`) || input.path.includes("..")) throw new UserFacingError("That file isn't in this account's library.");
    const storage: FileStorage = input.storage === "r2" ? "r2" : "supabase";
    const video = (MEDIA_VIDEO_MIME as readonly string[]).includes(input.mime);
    let size = input.size;
    if (video) {
      const max = UPLOAD_LIMITS[storage].video;
      size = (await checkDirectUpload("media", storage, input.path, { mimes: MEDIA_VIDEO_MIME, maxBytes: max, tooBig: `Videos can be up to ${limitLabel(max)}.` })) ?? input.size;
    } else {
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
      size = bytes.length;
    }
    const bucket = video ? "media" : "library";
    const res = await asUser((tx) => registerIntakeQuestionFile(tx, scope, { section: input.section, field: input.field, path: input.path, storage, name: input.name, mime: input.mime, sizeBytes: size })).catch(async (error) => {
      await removeFile(bucket, storage, input.path);
      throw error;
    });
    return after(sub, res);
  }, "finishQuestionUpload");
}

/** Takes a file off a question (archived in the Library). */
export async function removeQuestionFileAction(sub: string, id: string): Promise<DataResult<{ completion: number }>> {
  return runDataAction(async () => {
    const scope = await scopeFor(sub);
    const r = await asUser((tx) => removeIntakeQuestionFile(tx, scope, id));
    return { completion: r.completion };
  }, "removeQuestionFile");
}

/** A 10-minute link to open a document on a question, after the person's own read of it passed RLS. */
export async function questionFileLinkAction(sub: string, id: string): Promise<DataResult<{ url: string }>> {
  return runDataAction(async () => {
    await scopeFor(sub);
    const file = await asUser((tx) => intakeQuestionFileLocation(tx, sub, id));
    if (!file) throw new UserFacingError("That file isn't on this form any more.");
    return { url: await signedFileLink(file.bucket, file.storage, file.path, 600) };
  }, "questionFileLink");
}
