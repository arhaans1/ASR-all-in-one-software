import { loadSharp } from "./lazy-modules";

/**
 * Small previews of public images (the Library grid, the media picker) instead of the full files, which average over
 * half a megabyte. Made once per image and width by /api/thumb and kept by the CDN. docs/ARCHITECTURE.md "Speed".
 */
export const THUMB_WIDTHS = [160, 320, 640, 960, 1280, 1920] as const;
/** The sizes a published page's images are offered in (docs/FUNNELS.md "Speed"). */
export const PAGE_IMAGE_WIDTHS = [640, 960, 1280, 1920] as const;
export type ThumbWidth = (typeof THUMB_WIDTHS)[number];

/** Public buckets whose images can be previewed (the private ones are read through signed links instead). */
const THUMB_BUCKETS = ["media", "branding"];
/** Bigger files are shown as they are. */
export const THUMB_MAX_BYTES = 25 * 1024 * 1024;

export function isThumbWidth(w: number): w is ThumbWidth {
  return (THUMB_WIDTHS as readonly number[]).includes(w);
}

/**
 * The image to preview, only when it is a public file in this project's own storage, or in the public R2 bucket
 * (`r2Base`, docs/R2.md), so the route can't be used to fetch anything else; null otherwise.
 */
export function thumbnailSource(supabaseUrl: string, src: string, r2Base = ""): string | null {
  if (r2Base && src.startsWith(`${r2Base}/`)) return r2ThumbnailSource(r2Base, src);
  const base = supabaseUrl.replace(/\/+$/, "");
  const prefix = `${base}/storage/v1/object/public/`;
  if (!src.startsWith(prefix) || src.length > 1500) return null;
  let url: URL;
  try {
    url = new URL(src);
  } catch {
    return null;
  }
  if (url.origin !== new URL(base).origin || url.search || url.hash || url.username || url.password) return null;
  const rest = url.pathname.slice(new URL(prefix).pathname.length);
  const [bucket, ...parts] = rest.split("/");
  if (!bucket || !THUMB_BUCKETS.includes(bucket) || !parts.length) return null;
  if (parts.some((p) => !p || p === "." || p === ".." || /%2e%2e|%2f|%5c/i.test(p))) return null;
  return url.toString();
}

function r2ThumbnailSource(r2Base: string, src: string): string | null {
  if (src.length > 1500) return null;
  let url: URL;
  let base: URL;
  try {
    url = new URL(src);
    base = new URL(r2Base);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.origin !== base.origin || url.search || url.hash || url.username || url.password) return null;
  const parts = url.pathname.slice(base.pathname.replace(/\/+$/, "").length + 1).split("/");
  if (parts.length < 2 || parts.some((p) => !p || p === "." || p === ".." || /%2e%2e|%2f|%5c/i.test(p))) return null;
  return url.toString();
}

/** A WebP preview at most `width` pixels wide (never enlarged), or null when the bytes aren't an image sharp reads. */
export async function makeThumbnail(input: Uint8Array, width: ThumbWidth): Promise<Uint8Array | null> {
  const sharp = await loadSharp();
  try {
    return await sharp(input, { limitInputPixels: 60_000_000, failOn: "error", animated: false })
      .rotate()
      .resize({ width, withoutEnlargement: true })
      .webp({ quality: 72, effort: 3 })
      .toBuffer();
  } catch {
    return null;
  }
}
