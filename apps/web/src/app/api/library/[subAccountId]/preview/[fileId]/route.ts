import { getLibraryFile, isHeic, previewPath } from "@asr/core";
import { NextResponse } from "next/server";
import { signedFileLink } from "@/lib/library-storage";
import { asUser, requireMediaLibrary } from "@/lib/session";
import { ensureHeicPreview } from "@/lib/uploads";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * An iPhone (HEIC / HEIF) photo as a WebP the browser can show (docs/R2.md "Previews"): made from the original the
 * first time and kept next to it in the private bucket, then opened on a 10-minute signed link, only after the person's
 * own read of the file (RLS). The original is never changed; Download gives it as it is.
 */
export async function GET(_: Request, { params }: { params: Promise<{ subAccountId: string; fileId: string }> }) {
  const { subAccountId, fileId } = await params;
  const missing = () => new Response("Not found", { status: 404, headers: { "x-content-type-options": "nosniff" } });
  if (!UUID.test(subAccountId) || !UUID.test(fileId)) return missing();
  await requireMediaLibrary(subAccountId);
  const file = await asUser((tx) => getLibraryFile(tx, subAccountId, fileId));
  if (!file || !isHeic(file.mime)) return missing();
  const made = await ensureHeicPreview(asUser, { ...file, subAccountId }).catch((error: unknown) => {
    console.error("photo preview failed", error instanceof Error ? error.message : "error");
    return false;
  });
  if (!made) return missing();
  // Kept a little less than the link lasts, so a grid doesn't ask again for every photo.
  return NextResponse.redirect(await signedFileLink("library", file.storage, previewPath(file.path), 600), { status: 302, headers: { "cache-control": "private, max-age=540", "x-content-type-options": "nosniff" } });
}
