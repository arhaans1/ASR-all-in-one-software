import { canAddMedia, LIBRARY_BUCKET, MEDIA_BUCKET, MULTIPART, partsProblem, r2Client, r2Config, r2UploadHeaders, UserFacingError, type FileStorage, type R2Kind } from "@asr/core";
import { asUser } from "@/lib/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * Where Library files are written and read (docs/R2.md). Cloudflare R2 once its settings are on the server, else
 * Supabase Storage with the person's own session (Storage RLS). R2's keys stay on the server and are used only after
 * the person's own checks: they may add files to this account (app.library_can, as them) before an upload address is
 * made or a file is stored, and a read link is made only after their own read of the file's row passed RLS.
 */

const bucketOf = (kind: R2Kind) => (kind === "media" ? MEDIA_BUCKET : LIBRARY_BUCKET);

function r2() {
  const cfg = r2Config();
  return cfg ? r2Client(cfg) : null;
}

function needR2() {
  const client = r2();
  if (!client) throw new UserFacingError("File storage changed while this was uploading. Please upload it again.");
  return client;
}

async function mayAdd(subAccountId: string) {
  if (!(await asUser((tx) => canAddMedia(tx, subAccountId)))) throw new UserFacingError("You can't add files to this Library.");
}

/** A one-time address the browser sends one new file to (PUT, with exactly these headers). */
export type DirectUpload = { path: string; url: string; headers: Record<string, string>; storage: FileStorage };

export async function startDirectUpload(subAccountId: string, kind: R2Kind, path: string, mime: string): Promise<DirectUpload> {
  const client = r2();
  if (client) {
    await mayAdd(subAccountId);
    const headers = r2UploadHeaders(mime);
    return { path, url: await client.presignPut(kind, path, headers), headers, storage: "r2" };
  }
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.storage.from(bucketOf(kind)).createSignedUploadUrl(path);
  if (error || !data) {
    console.error("upload url failed", error?.message);
    throw new UserFacingError("You can't add files here, or the upload couldn't start. Please try again.");
  }
  return { path, url: data.signedUrl, headers: { "content-type": mime, "x-upsert": "false" }, storage: "supabase" };
}

/** A big file the browser sends to R2 in parts (docs/R2.md "Big files in parts"). */
export type PartsUpload = { path: string; uploadId: string; partSize: number; storage: "r2" };

/** Starts an upload in parts, after checking the person may add files here. Null when R2 isn't set up. */
export async function startPartsUpload(subAccountId: string, kind: R2Kind, path: string, mime: string): Promise<PartsUpload | null> {
  const client = r2();
  if (!client) return null;
  await mayAdd(subAccountId);
  const uploadId = await client.startMultipart(kind, path, r2UploadHeaders(mime));
  return { path, uploadId, partSize: MULTIPART.partBytes, storage: "r2" };
}

const MAX_PART_URLS = 50;

/**
 * One-time addresses (1 hour) for some parts of an upload in parts, and the parts that arrived so far, after checking
 * again that the person may add files here. `done` is null when the upload is gone (finished, or dropped after a week).
 */
export async function partsUploadState(
  subAccountId: string,
  kind: R2Kind,
  path: string,
  uploadId: string,
  partNumbers: number[],
): Promise<{ urls: Record<number, string>; done: { partNumber: number; size: number }[] | null }> {
  const client = needR2();
  await mayAdd(subAccountId);
  const wanted = [...new Set(partNumbers)].filter((n) => Number.isInteger(n) && n >= 1).slice(0, MAX_PART_URLS);
  const urls: Record<number, string> = {};
  for (const n of wanted) urls[n] = await client.presignPart(kind, path, uploadId, n);
  const done = wanted.length ? [] : ((await client.listParts(kind, path, uploadId))?.map((p) => ({ partNumber: p.partNumber, size: p.size })) ?? null);
  return { urls, done };
}

/** Joins an upload's parts into the file once they're all there (every part, the right sizes, `size` in all). */
export async function finishPartsUpload(kind: R2Kind, path: string, uploadId: string, size: number): Promise<void> {
  const client = needR2();
  const parts = await client.listParts(kind, path, uploadId);
  if (!parts) throw new UserFacingError("That upload has expired. Please upload the file again.");
  const problem = partsProblem(parts, size);
  if (problem) throw new UserFacingError(`${problem}. Choose the same file again to finish uploading it.`);
  await client.completeMultipart(kind, path, uploadId, parts);
}

/**
 * The real size of a file the browser sent to R2, after checking it arrived with an allowed type and size (else it's
 * removed). Supabase uploads were limited by Storage itself, so this returns null for them.
 */
export async function checkDirectUpload(kind: R2Kind, storage: FileStorage, path: string, opts: { mimes: readonly string[]; maxBytes: number; tooBig: string }): Promise<number | null> {
  if (storage !== "r2") return null;
  const client = needR2();
  const head = await client.head(kind, path);
  if (!head || head.size <= 0) throw new UserFacingError("The file didn't arrive. Please upload it again.");
  if (!opts.mimes.includes(head.type) || head.size > opts.maxBytes) {
    await client.remove(kind, [path]).catch(() => undefined);
    throw new UserFacingError(head.size > opts.maxBytes ? opts.tooBig : "That file's type doesn't match. Please upload it again.");
  }
  return head.size;
}

/** Stores a file the server has (images uploaded through the app). Returns where it went. */
export async function putServerFile(subAccountId: string, kind: R2Kind, path: string, bytes: Uint8Array, mime: string): Promise<FileStorage> {
  const client = r2();
  if (client) {
    await mayAdd(subAccountId);
    await client.put(kind, path, bytes, mime);
    return "r2";
  }
  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.storage.from(bucketOf(kind)).upload(path, bytes as Uint8Array<ArrayBuffer>, { contentType: mime, upsert: false });
  if (error) {
    console.error("upload failed", error.message);
    throw new UserFacingError("Upload failed. Please try again.");
  }
  return "supabase";
}

/** A file's bytes (null when it's missing or bigger than `maxBytes`). */
export async function readFile(kind: R2Kind, storage: FileStorage, path: string, maxBytes: number): Promise<Uint8Array | null> {
  if (storage === "r2") return needR2().get(kind, path, maxBytes);
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.storage.from(bucketOf(kind)).download(path);
  if (error || !data || data.size > maxBytes) return null;
  return new Uint8Array(await data.arrayBuffer());
}

/** Removes a file again (an upload that was refused). Never throws. */
export async function removeFile(kind: R2Kind, storage: FileStorage, path: string): Promise<void> {
  try {
    if (storage === "r2") await needR2().remove(kind, [path]);
    else await (await createSupabaseServerClient()).storage.from(bucketOf(kind)).remove([path]);
  } catch (error) {
    console.error("file remove failed", error instanceof Error ? error.message : "error");
  }
}

/** A short-lived link to one file, made after the person's own read of its row passed RLS. */
export async function signedFileLink(kind: R2Kind, storage: FileStorage, path: string, seconds: number, download?: string): Promise<string> {
  if (storage === "r2") return needR2().presignGet(kind, path, seconds, download);
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.storage.from(bucketOf(kind)).createSignedUrl(path, seconds, download ? { download } : undefined);
  if (error || !data) throw new UserFacingError("Couldn't open that file. Please try again.");
  return data.signedUrl;
}
