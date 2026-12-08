import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { UserFacingError } from "./errors";

/**
 * Images in docs (docs/DOCS.md "Images"): stored in the public Storage bucket "doc-images" under
 * "<sub_account_id>/<doc_id>/<random>.webp" (migration 0805), uploaded as the person (storage rules: docs.edit).
 */
export const DOC_IMAGES_BUCKET = "doc-images";
/** Largest image people can add (before it's re-encoded). */
export const DOC_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
/** Re-encoded images are at most this wide, and fit the bucket's 5 MB limit. */
const MAX_WIDTH = 2000;
const STORED_MAX_BYTES = 5 * 1024 * 1024;
const FORMATS = new Set(["png", "jpeg", "gif", "webp"]);

/**
 * An image as it's stored: WebP (animated GIFs stay animated), turned upright, at most 2000 px wide, without its
 * metadata (camera, location). Anything that isn't a PNG, JPEG, GIF or WebP image is refused.
 */
export async function prepareDocImage(data: Buffer): Promise<Buffer> {
  if (data.length > DOC_IMAGE_MAX_BYTES) throw new UserFacingError("Images can be up to 10 MB.");
  let format: string | undefined;
  try {
    format = (await sharp(data).metadata()).format;
  } catch {
    format = undefined;
  }
  if (!format || !FORMATS.has(format)) throw new UserFacingError("That file isn't an image we can add (PNG, JPEG, GIF or WebP).");
  const animated = format === "gif" || format === "webp";
  let out: Buffer;
  try {
    out = await sharp(data, { animated, limitInputPixels: 100_000_000 }).rotate().resize({ width: MAX_WIDTH, withoutEnlargement: true }).webp({ quality: 82 }).toBuffer();
  } catch {
    throw new UserFacingError("That image couldn't be read.");
  }
  if (out.length > STORED_MAX_BYTES) throw new UserFacingError("That image is too large once converted. Try a smaller one.");
  return out;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The folder of one doc's images: "<sub_account_id>/<doc_id>". */
export function docImageFolder(subAccountId: string, docId: string): string {
  if (!UUID.test(subAccountId) || !UUID.test(docId)) throw new UserFacingError("That doc wasn't found.");
  return `${subAccountId}/${docId}`;
}

/** Where a new image of a doc goes. */
export function docImagePath(subAccountId: string, docId: string): string {
  return `${docImageFolder(subAccountId, docId)}/${randomUUID()}.webp`;
}

/** At most this many `data:` images in one save are moved to Storage; any more stay inside the doc. */
const INLINE_IMAGES_MAX = 50;
const INLINE_IMAGE = /(<img\b[^>]*?\ssrc=")(data:image\/(?:png|jpe?g|gif|webp);base64,[^"]+)(")/gi;

/**
 * Moves images kept inside a doc's HTML (`data:` links: Word imports, the MCP) to Storage: each is prepared like an
 * uploaded image, handed to `store` (which saves it and returns its public link) and its `src` replaced. An image that
 * can't be read or stored stays inside the doc. Returns the new HTML and the stored paths (to remove if the save fails).
 */
export async function storeInlineDocImages(
  html: string,
  subAccountId: string,
  docId: string,
  store: (path: string, data: Buffer) => Promise<string>,
): Promise<{ html: string; paths: string[] }> {
  const found = [...html.matchAll(INLINE_IMAGE)].slice(0, INLINE_IMAGES_MAX);
  if (!found.length) return { html, paths: [] };
  const urls = new Map<string, string>();
  const paths: string[] = [];
  for (const m of found) {
    const src = m[2]!;
    if (urls.has(src)) continue;
    try {
      const data = await prepareDocImage(Buffer.from(src.slice(src.indexOf(",") + 1), "base64"));
      const path = docImagePath(subAccountId, docId);
      urls.set(src, await store(path, data));
      paths.push(path);
    } catch (error) {
      if (!(error instanceof UserFacingError)) console.error("doc image store failed", error);
    }
  }
  if (!urls.size) return { html, paths };
  return { html: html.replace(INLINE_IMAGE, (all, pre: string, src: string, post: string) => (urls.has(src) ? `${pre}${urls.get(src)}${post}` : all)), paths };
}
