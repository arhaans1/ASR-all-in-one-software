"use server";

import { archiveMedia, dimensions, folderCategory, listMedia, MEDIA_BUCKET, MEDIA_FOLDERS, MEDIA_MIME, MEDIA_VIDEO_MAX_BYTES, MEDIA_VIDEO_MIME, mediaPublicUrl, mediaUploadPath, registerMediaUpload, updateMedia, UserFacingError, type MediaItem } from "@asr/core";
import { revalidatePath } from "next/cache";
import { runDataAction, type DataResult } from "@/lib/actions";
import { asUser, requireMediaLibrary } from "@/lib/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/** The Library's images and videos (docs/ONBOARDING-REVAMP.md §4). Files are written with the person's own session (Storage RLS). */
const UPLOAD_MAX = 10 * 1024 * 1024;
const libraryPath = (sub: string) => `/s/${sub}/media`;
function revalidateLibrary(sub: string) {
  revalidatePath(libraryPath(sub));
  revalidatePath(`/s/${sub}/dashboard/library`);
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
  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.storage.from(MEDIA_BUCKET).upload(path, new Uint8Array(bytes), { contentType: file.type, upsert: false });
  if (error) {
    console.error("media upload failed", error.message);
    throw new UserFacingError("Upload failed. Please try again.");
  }
  const id = await asUser((tx) =>
    registerMediaUpload(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, { path, name: file.name.slice(0, 200), mime: file.type as (typeof MEDIA_MIME)[number], sizeBytes: file.size, width: size.width, height: size.height, folder: folder as "other", folderId, funnelId }),
  );
  revalidateLibrary(subAccountId);
  return { id, path };
}

export async function uploadMediaAction(subAccountId: string, form: FormData): Promise<DataResult<string>> {
  return runDataAction(async () => (await storeUpload(subAccountId, form)).id, "uploadMedia");
}

/** For image fields that upload in place (the email designer): returns the image's public address. */
export async function uploadMediaImageAction(subAccountId: string, form: FormData): Promise<DataResult<{ id: string; url: string }>> {
  return runDataAction(async () => {
    const { id, path } = await storeUpload(subAccountId, form);
    return { id, url: mediaPublicUrl(path) };
  }, "uploadMedia");
}

/**
 * Videos skip the server: this makes a one-time upload address with the person's own session (Storage RLS checks
 * they may add files here), the browser sends the file straight to Storage, then finishVideoUploadAction records it.
 */
export async function startVideoUploadAction(subAccountId: string, input: { name: string; mime: string; size: number; folder: string; folderId?: string | null }): Promise<DataResult<{ path: string; signedUrl: string }>> {
  return runDataAction(async () => {
    await requireMediaLibrary(subAccountId);
    if (!(MEDIA_VIDEO_MIME as readonly string[]).includes(input.mime)) throw new UserFacingError("Use an MP4 or MOV video.");
    if (!(input.size > 0) || input.size > MEDIA_VIDEO_MAX_BYTES) throw new UserFacingError("Videos can be up to 50 MB.");
    const folder = await categoryFor(input.folder, uuidOrNull(input.folderId));
    const path = mediaUploadPath(subAccountId, folder, input.mime === "video/quicktime" ? "video.mov" : "video.mp4");
    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase.storage.from(MEDIA_BUCKET).createSignedUploadUrl(path);
    if (error || !data) {
      console.error("video upload url failed", error?.message);
      throw new UserFacingError("You can't upload videos here, or the upload couldn't start. Please try again.");
    }
    return { path, signedUrl: data.signedUrl };
  }, "startVideoUpload");
}

export async function finishVideoUploadAction(subAccountId: string, input: { path: string; name: string; mime: string; size: number; folder: string; folderId?: string | null }): Promise<DataResult<{ id: string; url: string }>> {
  return runDataAction(async () => {
    const ctx = await requireMediaLibrary(subAccountId);
    if (!(MEDIA_VIDEO_MIME as readonly string[]).includes(input.mime)) throw new UserFacingError("Use an MP4 or MOV video.");
    const folderId = uuidOrNull(input.folderId);
    const folder = await categoryFor(input.folder, folderId);
    const id = await asUser((tx) =>
      registerMediaUpload(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, { path: input.path, name: input.name.slice(0, 200) || "Video", mime: input.mime as (typeof MEDIA_VIDEO_MIME)[number], sizeBytes: input.size, folder: folder as "other", folderId }),
    );
    revalidateLibrary(subAccountId);
    return { id, url: mediaPublicUrl(input.path) };
  }, "finishVideoUpload");
}

export async function updateMediaAction(subAccountId: string, id: string, input: { name?: string; folder?: string; tags?: string[] }): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireMediaLibrary(subAccountId);
    await asUser((tx) => updateMedia(tx, subAccountId, id, input as { folder?: "other" }));
    revalidateLibrary(subAccountId);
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
