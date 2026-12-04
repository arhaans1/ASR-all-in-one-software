"use server";

import { archiveMedia, dimensions, listMedia, MEDIA_BUCKET, MEDIA_MIME, mediaPublicUrl, mediaUploadPath, registerMediaUpload, updateMedia, UserFacingError, type MediaItem } from "@asr/core";
import { revalidatePath } from "next/cache";
import { runDataAction, type DataResult } from "@/lib/actions";
import { asUser, requireMediaLibrary } from "@/lib/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/** The media library (docs/AI-GENERATORS.md). Files are written with the person's own session (Storage RLS). */
const UPLOAD_MAX = 10 * 1024 * 1024;
const libraryPath = (sub: string) => `/s/${sub}/media`;

/** Uploads the form's image with the person's own session and records it in the library. */
async function storeUpload(subAccountId: string, form: FormData) {
  const ctx = await requireMediaLibrary(subAccountId);
  const file = form.get("file");
  if (!(file instanceof File) || !file.size) throw new UserFacingError("Choose an image.");
  if (!(MEDIA_MIME as readonly string[]).includes(file.type)) throw new UserFacingError("Use a PNG, JPEG, WebP or GIF image.");
  if (file.size > UPLOAD_MAX) throw new UserFacingError("Images can be up to 10 MB.");
  const folder = String(form.get("folder") ?? "other");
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
    registerMediaUpload(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, { path, name: file.name.slice(0, 200), mime: file.type as (typeof MEDIA_MIME)[number], sizeBytes: file.size, width: size.width, height: size.height, folder: folder as "other", funnelId }),
  );
  revalidatePath(libraryPath(subAccountId));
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

export async function updateMediaAction(subAccountId: string, id: string, input: { name?: string; folder?: string; tags?: string[] }): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireMediaLibrary(subAccountId);
    await asUser((tx) => updateMedia(tx, subAccountId, id, input as { folder?: "other" }));
    revalidatePath(libraryPath(subAccountId));
    return null;
  });
}

export async function archiveMediaAction(subAccountId: string, id: string, archived: boolean): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await requireMediaLibrary(subAccountId);
    await asUser((tx) => archiveMedia(tx, subAccountId, id, archived));
    revalidatePath(libraryPath(subAccountId));
    return null;
  });
}

/** For the image picker in the page, funnel and email editors. */
export async function listMediaAction(subAccountId: string, folder: string | null): Promise<DataResult<MediaItem[]>> {
  return runDataAction(async () => {
    await requireMediaLibrary(subAccountId);
    return asUser((tx) => listMedia(tx, subAccountId, { folder }));
  });
}
