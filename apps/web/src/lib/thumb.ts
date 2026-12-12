import { storedCopies, variantSrcset, type PageImages } from "@asr/core/image-variants-shared";
import { normalizeR2Base } from "@asr/core/r2-public";
import type { ThumbWidth } from "@asr/core/thumbnails";

const STORAGE = `${(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/+$/, "")}/storage/v1/object/public/`;
/** Library files kept in Cloudflare R2 (docs/R2.md): "<public bucket address>/". */
const R2 = ((base) => (base ? `${base}/` : ""))(normalizeR2Base(process.env.NEXT_PUBLIC_R2_PUBLIC_URL));

const isStorage = (url: string) => (STORAGE.startsWith("http") && url.startsWith(STORAGE)) || (!!R2 && url.startsWith(R2));

/** A small preview of a public storage image (made by /api/thumb), or the URL itself for anything else. */
export function thumbUrl(url: string, width: ThumbWidth = 320): string {
  if (!isStorage(url) || url.includes("?")) return url;
  return `/api/thumb?w=${width}&src=${encodeURIComponent(url)}`;
}

/** Resized WebP copies of a public storage image for `srcset` (published pages; docs/FUNNELS.md "Speed"), or undefined. */
export function thumbSrcSet(url: string): string | undefined {
  if (!isStorage(url) || url.includes("?")) return undefined;
  if (!(R2 && url.startsWith(R2) ? /\.(?:jpe?g|png|webp|avif)$/i : /\/(?:media|branding)\/[^#]+\.(?:jpe?g|png|webp|avif)$/i).test(url)) return undefined;
  const enc = encodeURIComponent(url);
  return ([640, 960, 1280, 1920] as const).map((w) => `/api/thumb?w=${w}&src=${enc} ${w}w`).join(", ");
}

/** A `srcset` of a Library image's stored WebP copies (lib/image-variants), when the page knows it has them. */
export function storedSrcSet(url: string, images: PageImages | undefined): string | undefined {
  const copies = storedCopies(url, STORAGE, images);
  return copies ? variantSrcset(copies.path, copies.widths) : undefined;
}
