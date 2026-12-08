"use client";

import { finishVideoUploadAction, startVideoUploadAction, uploadMediaAction } from "@/app/media-actions";

export const VIDEO_TYPES = ["video/mp4", "video/quicktime"];

/**
 * Adds an image or video to the account's Library: images go through the server action; videos go straight from the
 * browser to Storage on a one-time upload address made with the person's session, then get recorded. `folder` is the
 * category ("" lets the Library folder decide); `folderId` the Library folder (left out: filed by the template).
 */
export async function uploadToLibrary(subAccountId: string, file: File, folder: string, folderId: string | null = null): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  if (!VIDEO_TYPES.includes(file.type)) {
    const form = new FormData();
    form.set("file", file);
    form.set("folder", folder);
    if (folderId) form.set("folderId", folderId);
    const res = await uploadMediaAction(subAccountId, form);
    return "error" in res ? { ok: false, error: res.error } : { ok: true, id: res.data };
  }
  const start = await startVideoUploadAction(subAccountId, { name: file.name, mime: file.type, size: file.size, folder, folderId });
  if ("error" in start) return { ok: false, error: start.error };
  const put = await fetch(start.data.signedUrl, { method: "PUT", headers: { "content-type": file.type, "x-upsert": "false" }, body: file }).catch(() => null);
  if (!put?.ok) return { ok: false, error: "The video didn't upload. Check your connection and try again." };
  const done = await finishVideoUploadAction(subAccountId, { path: start.data.path, name: file.name, mime: file.type, size: file.size, folder, folderId });
  return "error" in done ? { ok: false, error: done.error } : { ok: true, id: done.data.id };
}
