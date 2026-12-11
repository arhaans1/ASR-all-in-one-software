import { storedCopies, variantSrcset, type PageImages } from "@asr/core/image-variants-shared";
import type { ThumbWidth } from "@asr/core/thumbnails";

const STORAGE = `${(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/+$/, "")}/storage/v1/object/public/`;

/** A small preview of a public storage image (made by /api/thumb), or the URL itself for anything else. */
export function thumbUrl(url: string, width: ThumbWidth = 320): string {
  if (!STORAGE.startsWith("http") || !url.startsWith(STORAGE) || url.includes("?")) return url;
  return `/api/thumb?w=${width}&src=${encodeURIComponent(url)}`;
}

/** Resized WebP copies of a public storage image for `srcset` (published pages; docs/FUNNELS.md "Speed"), or undefined. */
export function thumbSrcSet(url: string): string | undefined {
  if (!STORAGE.startsWith("http") || !url.startsWith(STORAGE) || url.includes("?") || !/\/(?:media|branding)\/[^#]+\.(?:jpe?g|png|webp|avif)$/i.test(url)) return undefined;
  const enc = encodeURIComponent(url);
  return ([640, 960, 1280, 1920] as const).map((w) => `/api/thumb?w=${w}&src=${enc} ${w}w`).join(", ");
}

/** A `srcset` of a Library image's stored WebP copies (lib/image-variants), when the page knows it has them. */
export function storedSrcSet(url: string, images: PageImages | undefined): string | undefined {
  const copies = storedCopies(url, STORAGE, images);
  return copies ? variantSrcset(copies.path, copies.widths) : undefined;
}
