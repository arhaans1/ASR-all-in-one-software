import { mediaPublicUrl } from "./ai-gen/images";
import { MAX_FILE_BYTES } from "./file-types";
import { r2Config, r2PublicBase, r2PublicUrl } from "./r2";

/**
 * Where a Library file is kept (media_assets.storage, migration 0914; docs/R2.md): "supabase" (Supabase Storage, the
 * "media" and "library" buckets) or "r2" (Cloudflare R2, when it's set up). New uploads go to R2 once it is; files
 * already in Supabase Storage stay there and keep working.
 */
export type FileStorage = "supabase" | "r2";

/** Where new Library uploads go. */
export const libraryStorage = (env: Record<string, string | undefined> = process.env): FileStorage => (r2Config(env) ? "r2" : "supabase");

/** A Library image's or video's public address, wherever it's kept. */
export function mediaFileUrl(file: { path: string; storage?: string | null }, env: Record<string, string | undefined> = process.env): string {
  if (file.storage === "r2") {
    const base = r2PublicBase(env);
    if (base) return r2PublicUrl(base, file.path);
  }
  return mediaPublicUrl(file.path);
}

const MB = 1024 * 1024;
/**
 * The most one file can be, by where it goes (docs/R2.md "Limits"): 20 GiB of any type in R2, sent in parts. Without R2
 * it's Supabase Storage's 50 MB.
 */
export const UPLOAD_LIMITS: Record<FileStorage, number> = { supabase: 50 * MB, r2: MAX_FILE_BYTES };

/**
 * Files go to R2 in 16 MB parts (docs/R2.md "Big files in parts"): R2 wants every part but the last the same size, and
 * at least 5 MB; 20 GiB is 1,280 of them. A dropped connection then costs a part, not the whole file, and choosing the
 * same file again carries on from the parts that arrived.
 */
export const MULTIPART = { partBytes: 16 * MB } as const;

/** How many parts a file of `size` bytes has. */
export const partCount = (size: number, partBytes: number = MULTIPART.partBytes) => Math.max(1, Math.ceil(size / partBytes));

/**
 * Whether the parts that arrived make the whole file: every part from 1 to the last, each the part size but the last,
 * and `size` bytes in all. Returns what's wrong, or null.
 */
export function partsProblem(parts: { partNumber: number; size: number }[], size: number, partBytes: number = MULTIPART.partBytes): string | null {
  const n = partCount(size, partBytes);
  if (parts.length > n) return "There are more parts than the file has";
  if (parts.length < n) return `${n - parts.length} part${n - parts.length === 1 ? " is" : "s are"} missing`;
  let total = 0;
  for (const [i, p] of parts.entries()) {
    if (p.partNumber !== i + 1) return `Part ${i + 1} is missing`;
    if (i < n - 1 && p.size !== partBytes) return `Part ${i + 1} is the wrong size`;
    total += p.size;
  }
  return total === size ? null : "The parts don't add up to the file";
}

/** "50 MB", "20 GB". */
export const limitLabel = (bytes: number) => (bytes >= 1000 * MB ? `${Math.round(bytes / (1024 * MB))} GB` : `${Math.round(bytes / MB)} MB`);
