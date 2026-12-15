import { mediaPublicUrl } from "./ai-gen/images";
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
 * Upload limits by where the file goes. Supabase's Free plan caps a file at 50 MB; R2 has no such cap, so videos
 * (straight from the browser) take up to 2 GB and documents (checked by their bytes on the server) up to 100 MB.
 * Images go through the app either way (10 MB in the app, 15 MB through MCP).
 */
export const UPLOAD_LIMITS: Record<FileStorage, { video: number; document: number }> = {
  supabase: { video: 50 * MB, document: 50 * MB },
  r2: { video: 2000 * MB, document: 100 * MB },
};

/**
 * Big videos go to R2 in parts (docs/R2.md "Big files in parts"): from 64 MB, in 16 MB parts (R2 wants every part but
 * the last the same size, and at least 5 MB). A dropped connection then costs a part, not the whole file, and choosing
 * the same file again carries on from the parts that arrived.
 */
export const MULTIPART = { minBytes: 64 * MB, partBytes: 16 * MB } as const;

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

/** "50 MB", "2 GB". */
export const limitLabel = (bytes: number) => (bytes >= 1000 * MB ? `${Math.round(bytes / (1000 * MB))} GB` : `${Math.round(bytes / MB)} MB`);
