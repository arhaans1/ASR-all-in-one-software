/**
 * Stored WebP copies of Library images (docs/FUNNELS.md "Speed"). The jobs tick makes them once per image (new uploads
 * within a minute, existing images as a backfill): one copy at each page width below the image's own width and one at
 * its own width (at most 1920), next to the original as `<path without extension>.w<width>.webp`, with a one-year cache.
 * The original stays as it was (emails and downloads use it). Published pages point at the copies through
 * `/_img/media/<path>` on their own domain, which the CDN keeps for a year (apps/web/src/app/cdn/img passes the
 * file through from storage; next.config.ts `imageVariantRewrites`); images without copies keep /api/thumb.
 */
export const VARIANT_WIDTHS = [320, 640, 960, 1280, 1920] as const;
export const VARIANT_MAX_WIDTH = 1920;
/** The same-origin address of the media bucket's copies (passed through from public storage by /cdn/img). */
export const VARIANT_PREFIX = "/_img/media/";
/** A copy's media path (`<account>/<folder>/<file>.w<width>.webp`): plain names only, no `..` or hidden folders. */
export const COPY_PATH = /^[A-Za-z0-9][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9][A-Za-z0-9_.-]*)*\.w\d{2,4}\.webp$/;
export type ImageVariants = { width: number | null; height: number | null; variants: number[] };
/** A page's images with stored copies, by media path (`<account>/<folder>/<file>`). */
export type PageImages = Record<string, ImageVariants>;

/** The copies to make of an image this wide: the page widths clearly below it, and its own width (at most 1920). */
export function variantWidths(width: number): number[] {
  const own = Math.min(Math.round(width), VARIANT_MAX_WIDTH);
  if (!(own > 0)) return [];
  return [...VARIANT_WIDTHS.filter((w) => w <= own * 0.9), own];
}

/** Where a copy is stored in the media bucket. */
export const variantPath = (path: string, width: number) => `${path.replace(/\.[a-z0-9]{1,5}$/i, "")}.w${width}.webp`;

/** A copy's address on the page's own domain. */
export const variantSrc = (path: string, width: number) => VARIANT_PREFIX + variantPath(path, width).split("/").map(encodeURIComponent).join("/");

/** The smallest copy at least `min` wide (or the widest). */
export function pickVariant(widths: number[], min: number): number {
  const sorted = [...widths].sort((a, b) => a - b);
  return sorted.find((w) => w >= min) ?? sorted[sorted.length - 1]!;
}

/**
 * The stored copies of an image at this public storage address (`storage`: `<supabase>/storage/v1/object/public/`),
 * sorted by width, or null when it has none.
 */
export function storedCopies(src: string, storage: string | undefined, images: PageImages | undefined): { path: string; widths: number[] } | null {
  if (!storage || !images) return null;
  const prefix = `${storage}media/`;
  if (!src.startsWith(prefix)) return null;
  let path: string;
  try {
    path = decodeURIComponent(src.slice(prefix.length).replace(/[?#].*$/, ""));
  } catch {
    return null;
  }
  const info = images[path];
  return info?.variants.length ? { path, widths: [...info.variants].sort((a, b) => a - b) } : null;
}

/** A `srcset` of an image's copies, up to the smallest copy at least `max` wide (all of them without `max`). */
export function variantSrcset(path: string, widths: number[], max?: number): string {
  const top = max ? pickVariant(widths, max) : Infinity;
  return [...widths]
    .sort((a, b) => a - b)
    .filter((w) => w <= top)
    .map((w) => `${variantSrc(path, w)} ${w}w`)
    .join(", ");
}
