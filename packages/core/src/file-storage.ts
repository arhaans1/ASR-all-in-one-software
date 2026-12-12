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

/** "50 MB", "2 GB". */
export const limitLabel = (bytes: number) => (bytes >= 1000 * MB ? `${Math.round(bytes / (1000 * MB))} GB` : `${Math.round(bytes / MB)} MB`);
