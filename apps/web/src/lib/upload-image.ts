"use client";

import type { MediaFolder } from "@asr/core/media-client";
import { uploadMediaImageAction } from "@/app/media-actions";

/**
 * What one upload request may carry. The host refuses bigger request bodies before the app sees them (about 4.5 MB on
 * Vercel), so the image fields' Upload button shrinks bigger photos in the browser first instead of failing.
 */
export const IMAGE_SEND_MAX = 4 * 1024 * 1024;
const MAX_SIDE = 2560;

function encode(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

/**
 * A big PNG, JPEG or WebP made smaller than IMAGE_SEND_MAX: at most 2560 px on its longest side, as WebP (JPEG where
 * the browser can't make WebP), stepping the size down until it fits. Smaller files and GIFs come back as they are.
 */
export async function fitImageForUpload(file: File): Promise<File> {
  if (file.size <= IMAGE_SEND_MAX || file.type === "image/gif") return file;
  const bitmap = await createImageBitmap(file);
  try {
    let side = Math.min(MAX_SIDE, Math.max(bitmap.width, bitmap.height));
    for (let attempt = 0; attempt < 6; attempt++) {
      const scale = side / Math.max(bitmap.width, bitmap.height);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      let blob = await encode(canvas, "image/webp", 0.9);
      if (!blob || blob.type !== "image/webp") blob = await encode(canvas, "image/jpeg", 0.88);
      if (blob && blob.size <= IMAGE_SEND_MAX) {
        const ext = blob.type === "image/webp" ? "webp" : "jpg";
        return new File([blob], `${file.name.replace(/\.[^.]+$/, "") || "image"}.${ext}`, { type: blob.type });
      }
      side = Math.round(side * 0.75);
    }
  } finally {
    bitmap.close();
  }
  return file;
}

/**
 * Uploads an image from an image field (Upload buttons beside image addresses) into the account's Library and returns
 * its public address, or an error to show. It never throws: a refused or dropped request becomes a message, not a
 * crashed page.
 */
export async function uploadImageForField(subAccountId: string, file: File, folder: MediaFolder): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
  let send = file;
  try {
    send = await fitImageForUpload(file);
  } catch {
    // The browser couldn't read it (e.g. an unusual format): send the original; the server checks it.
  }
  if (send.size > IMAGE_SEND_MAX) {
    return { ok: false, error: send.type === "image/gif" ? "GIFs can be up to 4 MB here. Make it smaller and try again." : "That image is too big to upload. Choose one under 4 MB." };
  }
  try {
    const form = new FormData();
    form.set("file", send);
    form.set("folder", folder);
    const res = await uploadMediaImageAction(subAccountId, form);
    return "error" in res ? { ok: false, error: res.error } : { ok: true, url: res.data.url };
  } catch {
    return { ok: false, error: "The image didn't upload. Check your connection and try again." };
  }
}
