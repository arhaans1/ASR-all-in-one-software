"use client";

import { finishVideoUploadAction, startVideoUploadAction, uploadMediaAction } from "@/app/media-actions";

export const VIDEO_TYPES = ["video/mp4", "video/quicktime"];

/**
 * Sends a file to a one-time upload address (Cloudflare R2 or Supabase Storage; docs/R2.md) with exactly the headers
 * the server gave. `onProgress` gets 0–100 as it goes (big videos take a while).
 */
export function putFile(upload: { url: string; headers: Record<string, string> }, file: Blob, onProgress?: (percent: number) => void): Promise<boolean> {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", upload.url);
    for (const [k, v] of Object.entries(upload.headers)) xhr.setRequestHeader(k, v);
    if (onProgress) xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.min(99, Math.round((e.loaded / e.total) * 100)));
    xhr.onload = () => resolve(xhr.status >= 200 && xhr.status < 300);
    xhr.onerror = xhr.onabort = xhr.ontimeout = () => resolve(false);
    xhr.send(file);
  });
}

/**
 * Adds an image or video to the account's Library: images go through the server action; videos go straight from the
 * browser to storage on a one-time upload address, then get checked and recorded. `folder` is the category ("" lets
 * the Library folder decide); `folderId` the Library folder (left out: filed by the template).
 */
export async function uploadToLibrary(subAccountId: string, file: File, folder: string, folderId: string | null = null, onProgress?: (percent: number) => void): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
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
  if (!(await putFile(start.data, file, onProgress))) return { ok: false, error: "The video didn't upload. Check your connection and try again." };
  const done = await finishVideoUploadAction(subAccountId, { path: start.data.path, name: file.name, mime: file.type, size: file.size, folder, folderId, storage: start.data.storage });
  return "error" in done ? { ok: false, error: done.error } : { ok: true, id: done.data.id };
}
