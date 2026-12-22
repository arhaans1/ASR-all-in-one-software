"use client";

import { addUploads } from "@/lib/upload-store";

/**
 * Adds one file to the account's Library through the upload tray (lib/upload-store.ts) and waits for it. `folder` is
 * the category ("" lets the Library folder decide); `folderId` the Library folder (left out: filed by the template).
 */
export async function uploadToLibrary(
  subAccountId: string,
  file: File,
  folder: string,
  folderId: string | null = null,
): Promise<{ ok: true; id: string; file: { id: string; name: string; path: string; url: string | null; mime: string; width: number | null; height: number | null } } | { ok: false; error: string }> {
  const [up] = addUploads(subAccountId, [{ file, target: { kind: "library", folderId, category: folder || null } }]);
  const res = await up!.result;
  if (!res.ok) return res;
  if (res.done.kind !== "library") return { ok: false, error: "The file didn't upload. Please try again." };
  return { ok: true, id: res.done.file.id, file: res.done.file };
}
