import type { ThumbWidth } from "@asr/core/thumbnails";

const STORAGE = `${(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/+$/, "")}/storage/v1/object/public/`;

/** A small preview of a public storage image (made by /api/thumb), or the URL itself for anything else. */
export function thumbUrl(url: string, width: ThumbWidth = 320): string {
  if (!STORAGE.startsWith("http") || !url.startsWith(STORAGE) || url.includes("?")) return url;
  return `/api/thumb?w=${width}&src=${encodeURIComponent(url)}`;
}
