"use client";

import { finishVideoUploadAction, startVideoUploadAction, uploadMediaAction } from "@/app/media-actions";

export const VIDEO_TYPES = ["video/mp4", "video/quicktime"];

/**
 * Adds a file to the account's media library: images go through the server action; videos go straight from the
 * browser to Storage on a one-time upload address made with the person's session, then get recorded.
 */
export async function uploadToLibrary(subAccountId: string, file: File, folder: string): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  if (!VIDEO_TYPES.includes(file.type)) {
    const form = new FormData();
    form.set("file", file);
    form.set("folder", folder);
    const res = await uploadMediaAction(subAccountId, form);
    return "error" in res ? { ok: false, error: res.error } : { ok: true, id: res.data };
  }
  const start = await startVideoUploadAction(subAccountId, { name: file.name, mime: file.type, size: file.size, folder });
  if ("error" in start) return { ok: false, error: start.error };
  const put = await fetch(start.data.signedUrl, { method: "PUT", headers: { "content-type": file.type, "x-upsert": "false" }, body: file }).catch(() => null);
  if (!put?.ok) return { ok: false, error: "The video didn't upload. Check your connection and try again." };
  const done = await finishVideoUploadAction(subAccountId, { path: start.data.path, name: file.name, mime: file.type, size: file.size, folder });
  return "error" in done ? { ok: false, error: done.error } : { ok: true, id: done.data.id };
}
