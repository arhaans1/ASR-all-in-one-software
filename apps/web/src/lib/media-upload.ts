"use client";

import { finishVideoUploadAction, startVideoUploadAction, uploadMediaAction, videoPartsAction } from "@/app/media-actions";
import { sendParts, type PartsApi } from "@/lib/parts-upload";

export const VIDEO_TYPES = ["video/mp4", "video/quicktime"];

/**
 * Sends a file to a one-time upload address (Cloudflare R2 or Supabase Storage; docs/R2.md) with exactly the headers
 * the server gave. `onProgress` gets 0–100 as it goes (big videos take a while).
 */
export function putFile(upload: { url: string; headers: Record<string, string> }, file: Blob, onProgress?: (percent: number) => void, onLoaded?: (bytes: number) => void): Promise<boolean> {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", upload.url);
    for (const [k, v] of Object.entries(upload.headers)) xhr.setRequestHeader(k, v);
    if (onProgress || onLoaded)
      xhr.upload.onprogress = (e) => {
        onLoaded?.(e.loaded);
        if (onProgress && e.lengthComputable) onProgress(Math.min(99, Math.round((e.loaded / e.total) * 100)));
      };
    xhr.onload = () => resolve(xhr.status >= 200 && xhr.status < 300);
    xhr.onerror = xhr.onabort = xhr.ontimeout = () => resolve(false);
    xhr.send(file);
  });
}

/**
 * Adds an image or video to the account's Library: images go through the server action; videos go straight from the
 * browser to storage on a one-time upload address (big ones in parts: docs/R2.md "Big files in parts"), then get
 * checked and recorded. `folder` is the category ("" lets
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
  const key = resumeKey(subAccountId, file);
  const saved = readResume(key);
  let up: { path: string; storage: "r2" | "supabase" } & ({ uploadId: string; partSize: number } | { url: string; headers: Record<string, string> });
  if (saved) up = { ...saved, storage: "r2" };
  else {
    const start = await startVideoUploadAction(subAccountId, { name: file.name, mime: file.type, size: file.size, folder, folderId });
    if ("error" in start) return { ok: false, error: start.error };
    up = start.data;
  }
  if (!("uploadId" in up)) {
    if (!(await putFile(up, file, onProgress))) return { ok: false, error: "The video didn't upload. Check your connection and try again." };
  } else {
    // A big video goes up in parts; if the connection drops for good, choosing the same file again carries on.
    const { path, uploadId, partSize } = up;
    writeResume(key, { path, uploadId, partSize });
    const sent = await sendParts(file, partSize, partsApi(subAccountId, path, uploadId), { resume: !!saved, onProgress }).catch(() => "gone" as const);
    if (sent === "gone") {
      clearResume(key);
      // Start again from the beginning (once: a new upload isn't carried on, so it can't be "gone").
      return saved ? uploadToLibrary(subAccountId, file, folder, folderId, onProgress) : { ok: false, error: "The video didn't upload. Please try again." };
    }
    if (sent === "failed") return { ok: false, error: "The upload stopped: the connection dropped. Choose the same file again to carry on where it stopped." };
  }
  const done = await finishVideoUploadAction(subAccountId, {
    path: up.path,
    name: file.name,
    mime: file.type,
    size: file.size,
    folder,
    folderId,
    storage: up.storage,
    ...("uploadId" in up ? { uploadId: up.uploadId } : {}),
  });
  if ("error" in done) return { ok: false, error: done.error };
  clearResume(key);
  return { ok: true, id: done.data.id };
}

/** The server calls and the browser's upload for one upload in parts. */
function partsApi(subAccountId: string, path: string, uploadId: string): PartsApi {
  const parts = async (partNumbers: number[]) => {
    const res = await videoPartsAction(subAccountId, { path, uploadId, partNumbers });
    if ("error" in res) throw new Error(res.error);
    return res.data;
  };
  return {
    urls: async (numbers) => (await parts(numbers)).urls,
    done: async () => (await parts([])).done,
    put: (url, part, onLoaded) => putFile({ url, headers: {} }, part, undefined, onLoaded),
    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
}

// Uploads in parts that didn't finish, so choosing the same file again carries on (R2 drops unfinished uploads after
// 7 days; these are kept for 6).
type Resume = { path: string; uploadId: string; partSize: number };
const RESUME_DAYS = 6;
const resumeKey = (subAccountId: string, file: File) => `asr-upload:${subAccountId}:${file.name}:${file.size}:${file.lastModified}`;
function readResume(key: string): Resume | null {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? "null") as (Resume & { at: number }) | null;
    if (!v || typeof v.path !== "string" || typeof v.uploadId !== "string" || !(v.partSize > 0) || Date.now() - v.at > RESUME_DAYS * 86_400_000) return null;
    return { path: v.path, uploadId: v.uploadId, partSize: v.partSize };
  } catch {
    return null;
  }
}
function writeResume(key: string, v: Resume) {
  try {
    localStorage.setItem(key, JSON.stringify({ ...v, at: Date.now() }));
  } catch {
    // Private mode or a full store: it still uploads, it just can't carry on after a reload.
  }
}
function clearResume(key: string) {
  try {
    localStorage.removeItem(key);
  } catch {
    // ignore
  }
}
