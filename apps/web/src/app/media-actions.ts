"use server";

import { archiveMedia, dimensions, folderCategory, libraryStorage, limitLabel, listLibraryFolders, listMedia, MEDIA_FOLDERS, MEDIA_MIME, MEDIA_VIDEO_MIME, mediaFileUrl, mediaUploadPath, MULTIPART, registerMediaUpload, pickLibraryMedia, syncOnboardingFiles, updateMedia, UPLOAD_LIMITS, UserFacingError, type FileStorage, type LibraryFile, type LibraryFolder, type LibraryPickKind, type MediaItem } from "@asr/core";
import { revalidatePath } from "next/cache";
import { runDataAction, type DataResult } from "@/lib/actions";
import { checkDirectUpload, finishPartsUpload, partsUploadState, putServerFile, removeFile, startDirectUpload, startPartsUpload, type DirectUpload, type PartsUpload } from "@/lib/library-storage";
import { asUser, canUseLibrary, requireMediaLibrary, requireSubAccount } from "@/lib/session";

/**
 * The Library's images and videos (docs/ONBOARDING-REVAMP.md §4). Files go to Cloudflare R2 when it's set up, else
 * Supabase Storage with the person's own session (lib/library-storage.ts, docs/R2.md).
 */
const UPLOAD_MAX = 10 * 1024 * 1024;
const libraryPath = (sub: string) => `/s/${sub}/media`;
function revalidateLibrary(sub: string) {
  revalidatePath(libraryPath(sub));
}
/** A logo, photo or testimonial added or re-filed in the Library ticks its onboarding step (docs/ONBOARDING-REVAMP.md "Files from the Library"). */
async function syncOnboarding(sub: string) {
  const { ticked, unlocked } = await asUser((tx) => syncOnboardingFiles(tx, sub)).catch(() => ({ ticked: [] as string[], unlocked: false }));
  if (ticked.length) revalidatePath(`/s/${sub}/dashboard`, "layout");
  if (unlocked) revalidatePath(`/s/${sub}`, "layout");
}
const uuidOrNull = (v: unknown) => (typeof v === "string" && /^[0-9a-f-]{36}$/i.test(v) ? v : null);

/** The category for an upload: the one asked for, else the one the Library folder collects (Logos → brand), else other. */
async function categoryFor(asked: unknown, folderId: string | null): Promise<string> {
  if (typeof asked === "string" && (MEDIA_FOLDERS as readonly string[]).includes(asked)) return asked;
  return folderId ? asUser((tx) => folderCategory(tx, folderId)) : "other";
}

/** Uploads the form's image with the person's own session and records it in the library. */
async function storeUpload(subAccountId: string, form: FormData) {
  const ctx = await requireMediaLibrary(subAccountId);
  const file = form.get("file");
  if (!(file instanceof File) || !file.size) throw new UserFacingError("Choose an image.");
  if (!(MEDIA_MIME as readonly string[]).includes(file.type)) throw new UserFacingError("Use a PNG, JPEG, WebP or GIF image.");
  if (file.size > UPLOAD_MAX) throw new UserFacingError("Images can be up to 10 MB.");
  const folderId = uuidOrNull(form.get("folderId"));
  const folder = await categoryFor(form.get("folder"), folderId);
  const funnelId = String(form.get("funnelId") ?? "") || null;
  const bytes = Buffer.from(await file.arrayBuffer());
  const size = await dimensions(bytes).catch(() => null);
  if (!size?.width) throw new UserFacingError("That file isn't a readable image.");
  const path = mediaUploadPath(subAccountId, folder, file.name);
  const storage = await putServerFile(subAccountId, "media", path, new Uint8Array(bytes), file.type);
  const id = await asUser((tx) =>
    registerMediaUpload(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, { path, storage, name: file.name.slice(0, 200), mime: file.type as (typeof MEDIA_MIME)[number], sizeBytes: file.size, width: size.width, height: size.height, folder: folder as "other", folderId, funnelId }),
  ).catch(async (error) => {
    if (storage === "r2") await removeFile("media", storage, path);
    throw error;
  });
  revalidateLibrary(subAccountId);
  await syncOnboarding(subAccountId);
  return { id, url: mediaFileUrl({ path, storage }) };
}

export async function uploadMediaAction(subAccountId: string, form: FormData): Promise<DataResult<string>> {
  return runDataAction(async () => (await storeUpload(subAccountId, form)).id, "uploadMedia");
}

/** For image fields that upload in place (the email designer): returns the image's public address. */
export async function uploadMediaImageAction(subAccountId: string, form: FormData): Promise<DataResult<{ id: string; url: string }>> {
  return runDataAction(async () => {
    const { id, url } = await storeUpload(subAccountId, form);
    return { id, url };
  }, "uploadMedia");
}

/**
 * Videos skip the server: this makes a one-time upload address for one file (R2 after checking the person may add
 * files here, or Supabase Storage with their own session), the browser sends the file straight there, then
 * finishVideoUploadAction checks and records it. A big video (64 MB and up, with R2 set up) goes up in parts instead
 * (docs/R2.md "Big files in parts"): the browser asks videoPartsAction for each part's one-time address, and
 * finishVideoUploadAction (with the upload id) joins the parts first.
 */
export async function startVideoUploadAction(subAccountId: string, input: { name: string; mime: string; size: number; folder: string; folderId?: string | null }): Promise<DataResult<PartsUpload | DirectUpload>> {
  return runDataAction(async () => {
    await requireMediaLibrary(subAccountId);
    if (!(MEDIA_VIDEO_MIME as readonly string[]).includes(input.mime)) throw new UserFacingError("Use an MP4 or MOV video.");
    const max = UPLOAD_LIMITS[libraryStorage()].video;
    if (!(input.size > 0) || input.size > max) throw new UserFacingError(`Videos can be up to ${limitLabel(max)}.`);
    const folder = await categoryFor(input.folder, uuidOrNull(input.folderId));
    const path = mediaUploadPath(subAccountId, folder, input.mime === "video/quicktime" ? "video.mov" : "video.mp4");
    const parts = input.size >= MULTIPART.minBytes ? await startPartsUpload(subAccountId, "media", path, input.mime) : null;
    return parts ?? startDirectUpload(subAccountId, "media", path, input.mime);
  }, "startVideoUpload");
}

/** A video upload's path: in this account's Library, as startVideoUploadAction made it. */
function ownVideoPath(subAccountId: string, path: unknown): string {
  if (typeof path !== "string" || !path.startsWith(`${subAccountId}/`) || path.includes("..") || !/^[^/]+\/[a-z_]+\/[0-9a-f-]{36}\.(mp4|mov)$/.test(path)) throw new UserFacingError("That file isn't in this account's library.");
  return path;
}
const uploadIdOf = (v: unknown) => {
  if (typeof v !== "string" || !v || v.length > 1024 || /[\s<>&]/.test(v)) throw new UserFacingError("That upload isn't valid. Please upload the file again.");
  return v;
};

/**
 * An upload in parts: one-time addresses for the parts asked for, or (asking for none) the parts that arrived so far,
 * to carry on after a dropped connection or a reload. `done` is null when the upload is gone.
 */
export async function videoPartsAction(subAccountId: string, input: { path: string; uploadId: string; partNumbers: number[] }): Promise<DataResult<{ urls: Record<number, string>; done: { partNumber: number; size: number }[] | null }>> {
  return runDataAction(async () => {
    await requireMediaLibrary(subAccountId);
    const numbers = Array.isArray(input.partNumbers) ? input.partNumbers.filter((n) => Number.isInteger(n) && n >= 1 && n <= 10_000) : [];
    return partsUploadState(subAccountId, "media", ownVideoPath(subAccountId, input.path), uploadIdOf(input.uploadId), numbers);
  }, "videoParts");
}

export async function finishVideoUploadAction(
  subAccountId: string,
  input: { path: string; name: string; mime: string; size: number; folder: string; folderId?: string | null; storage?: FileStorage; uploadId?: string },
): Promise<DataResult<{ id: string; url: string }>> {
  return runDataAction(async () => {
    const ctx = await requireMediaLibrary(subAccountId);
    if (!(MEDIA_VIDEO_MIME as readonly string[]).includes(input.mime)) throw new UserFacingError("Use an MP4 or MOV video.");
    if (!input.path.startsWith(`${subAccountId}/`) || input.path.includes("..")) throw new UserFacingError("That file isn't in this account's library.");
    const storage: FileStorage = input.storage === "r2" ? "r2" : "supabase";
    const max = UPLOAD_LIMITS[storage].video;
    // An upload in parts: join them first (all there, the right sizes), then it's checked like any other.
    if (input.uploadId !== undefined) {
      if (storage !== "r2") throw new UserFacingError("That upload isn't valid. Please upload the file again.");
      if (!(input.size > 0) || input.size > max) throw new UserFacingError(`Videos can be up to ${limitLabel(max)}.`);
      await finishPartsUpload("media", ownVideoPath(subAccountId, input.path), uploadIdOf(input.uploadId), input.size);
    }
    const size = (await checkDirectUpload("media", storage, input.path, { mimes: MEDIA_VIDEO_MIME, maxBytes: max, tooBig: `Videos can be up to ${limitLabel(max)}.` })) ?? input.size;
    const folderId = uuidOrNull(input.folderId);
    const folder = await categoryFor(input.folder, folderId);
    const id = await asUser((tx) =>
      registerMediaUpload(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, { path: input.path, storage, name: input.name.slice(0, 200) || "Video", mime: input.mime as (typeof MEDIA_VIDEO_MIME)[number], sizeBytes: size, folder: folder as "other", folderId }),
    ).catch(async (error) => {
      if (storage === "r2") await removeFile("media", storage, input.path);
      throw error;
    });
    revalidateLibrary(subAccountId);
    await syncOnboarding(subAccountId);
    return { id, url: mediaFileUrl({ path: input.path, storage }) };
  }, "finishVideoUpload");
}

export async function updateMediaAction(subAccountId: string, id: string, input: { name?: string; folder?: string; tags?: string[] }): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireMediaLibrary(subAccountId);
    await asUser((tx) => updateMedia(tx, subAccountId, id, input as { folder?: "other" }));
    revalidateLibrary(subAccountId);
    if (input.folder) await syncOnboarding(subAccountId);
    return null;
  });
}

export async function archiveMediaAction(subAccountId: string, id: string, archived: boolean): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireMediaLibrary(subAccountId);
    await asUser((tx) => archiveMedia(tx, subAccountId, id, archived));
    revalidateLibrary(subAccountId);
    return null;
  });
}

/** For the image picker in the page, funnel and email editors (images only), and the social composer (`kind: "all"`). */
export async function listMediaAction(subAccountId: string, folder: string | null, kind: "image" | "all" = "image"): Promise<DataResult<MediaItem[]>> {
  return runDataAction(async () => {
    await requireMediaLibrary(subAccountId);
    return asUser((tx) => listMedia(tx, subAccountId, { folder, kind }));
  });
}

const PICK_KINDS: readonly LibraryPickKind[] = ["image", "video", "media", "download"];

/**
 * "Add from Library" on media fields (components/library-picker.tsx): one page of the account's images and/or videos
 * (public media only), as the signed-in person (RLS), plus the folders on the first page. `folderId`: a folder,
 * "unfiled", or "all".
 */
export async function pickLibraryMediaAction(
  subAccountId: string,
  input: { kind: LibraryPickKind; folderId?: string; query?: string; before?: string | null },
): Promise<DataResult<{ files: LibraryFile[]; next: string | null; folders: LibraryFolder[] | null }>> {
  return runDataAction(async () => {
    const ctx = await requireSubAccount(subAccountId);
    if (!canUseLibrary(ctx)) throw new UserFacingError("You don't have access to this account's Library.");
    const kind = PICK_KINDS.includes(input.kind) ? input.kind : "media";
    const folderId = input.folderId === "unfiled" ? null : uuidOrNull(input.folderId) ?? undefined;
    const query = typeof input.query === "string" ? input.query : "";
    const before = typeof input.before === "string" && input.before ? input.before : null;
    return asUser(async (tx) => {
      const page = await pickLibraryMedia(tx, subAccountId, { kind, folderId, query, before });
      return { ...page, folders: before ? null : (await listLibraryFolders(tx, subAccountId)).filter((f) => !f.hidden) };
    });
  }, "pickLibraryMedia");
}
