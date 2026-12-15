import { randomUUID } from "node:crypto";
import { UserFacingError } from "./errors";
import { loadSharp } from "./lazy-modules";

/**
 * Images portal members attach to community posts. Portal members have no Supabase session, so the
 * app's server stores the file after checking the signed student session (CLAUDE.md exception):
 * images only, up to 5 MB, re-encoded (WebP, at most 1600 px, metadata such as GPS removed) and
 * kept in the public `media` bucket under `<account>/community/<contact>/`.
 */

export const MAX_COMMUNITY_IMAGE_BYTES = 5 * 1024 * 1024;
const ACCEPTED = new Set(["jpeg", "png", "webp", "gif", "heif", "avif"]);

/** Checks the upload is a real image (JPG, PNG, WebP, GIF, HEIF or AVIF) of at most 5 MB. */
async function checkImage(input: Buffer) {
  if (input.length === 0) throw new UserFacingError("Choose an image.");
  if (input.length > MAX_COMMUNITY_IMAGE_BYTES) throw new UserFacingError("Images can be up to 5 MB.");
  let format: string | undefined;
  const sharp = await loadSharp();
  try {
    format = (await sharp(input, { limitInputPixels: 50_000_000 }).metadata()).format;
  } catch {
    throw new UserFacingError("That file isn't an image we can read. Use a JPG, PNG, WebP or GIF.");
  }
  if (!format || !ACCEPTED.has(format)) throw new UserFacingError("That file isn't an image we can read. Use a JPG, PNG, WebP or GIF.");
  return sharp;
}

/** Checks the upload is a real image of at most 5 MB and returns a compressed WebP. */
export async function compressCommunityImage(input: Buffer): Promise<{ data: Buffer; width: number; height: number }> {
  const sharp = await checkImage(input);
  try {
    const { data, info } = await sharp(input, { limitInputPixels: 50_000_000, failOn: "error" })
      .rotate() // honour the camera's orientation before the metadata is dropped
      .resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer({ resolveWithObject: true });
    return { data, width: info.width, height: info.height };
  } catch {
    throw new UserFacingError("That image couldn't be processed. Try another one.");
  }
}

/** A profile photo (docs/COMMUNITY.md "Members tab"): the same checks, cropped to a 400 px square WebP. */
export async function compressAvatarImage(input: Buffer): Promise<Buffer> {
  const sharp = await checkImage(input);
  try {
    return await sharp(input, { limitInputPixels: 50_000_000, failOn: "error" })
      .rotate()
      .resize({ width: 400, height: 400, fit: "cover", position: "attention" })
      .webp({ quality: 82 })
      .toBuffer();
  } catch {
    throw new UserFacingError("That image couldn't be processed. Try another one.");
  }
}

/** Where a member's profile photo is stored (their own community folder, so the same clean-up rules apply). */
export const avatarImagePath = (subAccountId: string, contactId: string) => `${subAccountId}/community/${contactId}/avatar-${randomUUID()}.webp`;

/** Where a member's image is stored in the media bucket. */
export const communityImagePath = (subAccountId: string, contactId: string) => `${subAccountId}/community/${contactId}/${randomUUID()}.webp`;

/** The media path of a community image of this account, or null for anything else (team links, other accounts). */
export function communityImagePathFromUrl(url: string | null | undefined, subAccountId: string) {
  if (!url) return null;
  const m = /\/storage\/v1\/object\/public\/media\/(.+)$/.exec(url);
  if (!m) return null;
  const path = m[1]!.split("/").map((p) => decodeURIComponent(p)).join("/");
  return path.startsWith(`${subAccountId}/community/`) && !path.includes("..") ? path : null;
}

export type CommunityImageStore = { put(path: string, data: Buffer): Promise<string>; remove(path: string): Promise<void> };

/** Storage with the server key, used only for portal members' community images (see the top of this file). */
export function communityImageStore(
  env: Record<string, string | undefined> = process.env,
  f: typeof fetch = fetch,
  unavailable = "Image uploads aren't set up yet. Post without an image for now.",
): CommunityImageStore {
  const base = (env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/+$/, "");
  const key = env.SUPABASE_SECRET_KEY ?? "";
  const enc = (p: string) => p.split("/").map(encodeURIComponent).join("/");
  const headers = () => {
    if (!base || !key) throw new UserFacingError(unavailable);
    return { apikey: key, authorization: `Bearer ${key}` };
  };
  return {
    async put(path, data) {
      const res = await f(`${base}/storage/v1/object/media/${enc(path)}`, {
        method: "POST",
        headers: { ...headers(), "content-type": "image/webp", "cache-control": "max-age=31536000" },
        body: new Uint8Array(data),
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) throw new Error(`Storage upload failed (${res.status})`);
      return `${base}/storage/v1/object/public/media/${enc(path)}`;
    },
    async remove(path) {
      const res = await f(`${base}/storage/v1/object/media`, {
        method: "DELETE",
        headers: { ...headers(), "content-type": "application/json" },
        body: JSON.stringify({ prefixes: [path] }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) throw new Error(`Storage delete failed (${res.status})`);
    },
  };
}

/** Removes a member image after its post (or the image) was deleted; failures are logged, not shown. */
export async function removeCommunityImage(url: string | null | undefined, subAccountId: string, store: CommunityImageStore = communityImageStore()) {
  const path = communityImagePathFromUrl(url, subAccountId);
  if (!path) return false;
  try {
    await store.remove(path);
    return true;
  } catch (error) {
    console.error("community image delete failed", error);
    return false;
  }
}
