/**
 * The email logo badge (server only; docs/ARCHITECTURE.md "Email logos in dark mode"): a copy of a stored logo
 * flattened onto an opaque white rounded rectangle. Gmail's dark mode (Android above all) darkens backgrounds and
 * colours in the email's HTML, white panels included, but never the pixels of an image, so a dark logo on its own
 * white badge stays readable. Public (GET /api/email/logo?p=<bucket>/<path>): only files in the project's public
 * Storage buckets that hold logos, nothing else is fetched, and the result is cached for good (paths are unique).
 */
import sharp from "sharp";
import { EMAIL_LOGO_BADGE } from "./email-footer";

const PATH = /^(branding|media)\/[A-Za-z0-9][A-Za-z0-9._/-]{0,400}\.(png|jpe?g|webp|gif)$/i;
export const EMAIL_LOGO_MAX_BYTES = 5 * 1024 * 1024;

/** The Storage path from the link (bucket/path), or null when it isn't a logo file in an allowed bucket. */
export function parseEmailLogoQuery(params: URLSearchParams): string | null {
  const p = params.get("p") ?? "";
  if (!PATH.test(p) || p.includes("..") || p.includes("//")) return null;
  return p;
}

/** Where the original is: the project's own public Storage, never another host. */
export function emailLogoOriginal(path: string, env: Record<string, string | undefined> = process.env): string | null {
  const base = (env.NEXT_PUBLIC_SUPABASE_URL ?? "").trim().replace(/\/+$/, "");
  if (!/^https?:\/\//.test(base)) return null;
  return `${base}/storage/v1/object/public/${path.split("/").map(encodeURIComponent).join("/")}`;
}

/**
 * The badge: the logo fitted into the inner box (enlarged or shrunk, so every badge has the same height or width),
 * with padding, on white with rounded corners (transparent outside them). PNG, drawn at twice the shown size.
 */
export async function emailLogoBadge(bytes: Uint8Array): Promise<Buffer> {
  const { innerWidth, innerHeight, padX, padY, radius } = EMAIL_LOGO_BADGE;
  const inner = await sharp(bytes, { limitInputPixels: 40_000_000 })
    .rotate()
    .resize(innerWidth, innerHeight, { fit: "inside" })
    .png()
    .toBuffer({ resolveWithObject: true });
  const width = inner.info.width + padX * 2;
  const height = inner.info.height + padY * 2;
  const panel = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" rx="${radius}" ry="${radius}" fill="#ffffff"/></svg>`,
  );
  return sharp(panel).composite([{ input: inner.data, left: padX, top: padY }]).png({ compressionLevel: 9 }).toBuffer();
}

/** Fetches the original from Storage (5 MB at most) and draws its badge; null when it can't be read. */
export async function fetchEmailLogoBadge(path: string, fetcher: typeof fetch = fetch): Promise<Buffer | null> {
  const url = emailLogoOriginal(path);
  if (!url) return null;
  const res = await fetcher(url, { signal: AbortSignal.timeout(8000), redirect: "error" }).catch(() => null);
  if (!res?.ok) return null;
  if (Number(res.headers.get("content-length") ?? 0) > EMAIL_LOGO_MAX_BYTES) return null;
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.byteLength === 0 || bytes.byteLength > EMAIL_LOGO_MAX_BYTES) return null;
  return emailLogoBadge(bytes).catch(() => null);
}
