/**
 * Email logo images (server only; docs/ARCHITECTURE.md "Email logos in dark mode"), made from a stored logo on
 * first use and cached for good (GET /api/email/logo?p=<bucket>/<path>&t=badge|dark). Gmail's dark mode (Android
 * above all) darkens every colour in an email's HTML, white panels included, but never the pixels of an image, so:
 * - badge: the logo baked onto its own opaque rounded panel, picked from the logo's brightness: white behind a dark
 *   logo, dark grey behind a light (white) one. A logo with its own solid background is used as it is.
 * - dark: the copy that mail apps following the reader's dark mode (Apple Mail...) show on their dark background:
 *   a dark logo with its black and grey turned light (colours kept). Anything else gets its badge.
 * Public: only files in the project's public Storage buckets that hold logos are read, nothing else.
 */
import sharp from "sharp";
import { EMAIL_LOGO_BADGE } from "./email-footer";

const PATH = /^(branding|media)\/[A-Za-z0-9][A-Za-z0-9._/-]{0,400}\.(png|jpe?g|webp|gif)$/i;
export const EMAIL_LOGO_MAX_BYTES = 5 * 1024 * 1024;
/** The panel behind a light logo. */
export const EMAIL_LOGO_DARK_PANEL = "#1f1f23";

export type EmailLogoKind = "badge" | "dark";
export type EmailLogoTone = "dark" | "light" | "opaque";

/** The Storage path (bucket/path) and kind from the link, or null when it isn't a logo file in an allowed bucket. */
export function parseEmailLogoQuery(params: URLSearchParams): { path: string; kind: EmailLogoKind } | null {
  const p = params.get("p") ?? "";
  if (!PATH.test(p) || p.includes("..") || p.includes("//")) return null;
  const t = params.get("t") ?? "badge";
  if (t !== "badge" && t !== "dark") return null;
  return { path: p, kind: t };
}

/** Where the original is: the project's own public Storage, never another host. */
export function emailLogoOriginal(path: string, env: Record<string, string | undefined> = process.env): string | null {
  const base = (env.NEXT_PUBLIC_SUPABASE_URL ?? "").trim().replace(/\/+$/, "");
  if (!/^https?:\/\//.test(base)) return null;
  return `${base}/storage/v1/object/public/${path.split("/").map(encodeURIComponent).join("/")}`;
}

type Raw = { data: Buffer; width: number; height: number };

/** The logo fitted into the inner box (enlarged or shrunk, so every logo shows at the same height or width). */
async function fitted(bytes: Uint8Array): Promise<Raw> {
  const { innerWidth, innerHeight } = EMAIL_LOGO_BADGE;
  const { data, info } = await sharp(bytes, { limitInputPixels: 40_000_000 })
    .rotate()
    .resize(innerWidth, innerHeight, { fit: "inside" })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

const luminance = (r: number, g: number, b: number) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;

/**
 * Whether a logo is dark or light (the brightness of its visible pixels, weighted by how opaque they are), or has its
 * own solid background (opaque corners and almost no transparency), which then stays as it is.
 */
export function logoTone({ data, width, height }: Raw): EmailLogoTone {
  const px = width * height;
  let opaque = 0;
  let weight = 0;
  let light = 0;
  for (let i = 0; i < px * 4; i += 4) {
    const a = data[i + 3]! / 255;
    if (a >= 0.98) opaque++;
    if (a < 0.12) continue;
    weight += a;
    light += a * luminance(data[i]!, data[i + 1]!, data[i + 2]!);
  }
  const corner = (x: number, y: number) => data[(y * width + x) * 4 + 3]! >= 250;
  const corners = corner(0, 0) && corner(width - 1, 0) && corner(0, height - 1) && corner(width - 1, height - 1);
  if (corners && opaque / px >= 0.97) return "opaque";
  return weight > 0 && light / weight > 0.6 ? "light" : "dark";
}

const png = (r: Raw) => sharp(r.data, { raw: { width: r.width, height: r.height, channels: 4 } }).png({ compressionLevel: 9 });

/** The badge (see above): PNG, drawn at twice the shown size, transparent outside its rounded corners. */
export async function emailLogoBadge(bytes: Uint8Array): Promise<Buffer> {
  const logo = await fitted(bytes);
  return badgeFrom(logo, logoTone(logo));
}

async function badgeFrom(logo: Raw, tone: EmailLogoTone): Promise<Buffer> {
  if (tone === "opaque") return png(logo).toBuffer();
  const { padX, padY, radius } = EMAIL_LOGO_BADGE;
  const width = logo.width + padX * 2;
  const height = logo.height + padY * 2;
  const fill = tone === "light" ? EMAIL_LOGO_DARK_PANEL : "#ffffff";
  const panel = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" rx="${radius}" ry="${radius}" fill="${fill}"/></svg>`,
  );
  return sharp(panel).composite([{ input: await png(logo).toBuffer(), left: padX, top: padY }]).png({ compressionLevel: 9 }).toBuffer();
}

/**
 * The dark-mode copy: for a dark logo, its black and greys turned light (lightness inverted) and its colours kept, on
 * a transparent background; for a light or solid logo, its badge (already fine on a dark background).
 */
export async function emailLogoDarkCopy(bytes: Uint8Array): Promise<Buffer> {
  const logo = await fitted(bytes);
  const tone = logoTone(logo);
  if (tone !== "dark") return badgeFrom(logo, tone);
  const out = Buffer.from(logo.data);
  for (let i = 0; i < out.length; i += 4) {
    if (out[i + 3] === 0) continue;
    const r = out[i]!, g = out[i + 1]!, b = out[i + 2]!;
    if (Math.max(r, g, b) - Math.min(r, g, b) > 48 || luminance(r, g, b) >= 0.5) continue; // colour, or already light
    out[i] = 255 - r;
    out[i + 1] = 255 - g;
    out[i + 2] = 255 - b;
  }
  return png({ data: out, width: logo.width, height: logo.height }).toBuffer();
}

/** Fetches the original from Storage (5 MB at most) and draws the image; null when it can't be read. */
export async function fetchEmailLogoImage(path: string, kind: EmailLogoKind, fetcher: typeof fetch = fetch): Promise<Buffer | null> {
  const url = emailLogoOriginal(path);
  if (!url) return null;
  const res = await fetcher(url, { signal: AbortSignal.timeout(8000), redirect: "error" }).catch(() => null);
  if (!res?.ok) return null;
  if (Number(res.headers.get("content-length") ?? 0) > EMAIL_LOGO_MAX_BYTES) return null;
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.byteLength === 0 || bytes.byteLength > EMAIL_LOGO_MAX_BYTES) return null;
  return (kind === "dark" ? emailLogoDarkCopy(bytes) : emailLogoBadge(bytes)).catch(() => null);
}
