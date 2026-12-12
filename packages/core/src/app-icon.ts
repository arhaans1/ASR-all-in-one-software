/**
 * The installed app's icons (server only; docs/ARCHITECTURE.md "Installed app branding"), drawn from an agency's logo
 * on first use and cached for good (GET /api/app-icon?p=<bucket>/<path>&k=<kind>&c=<colour>). The logo is centred on
 * a square tile:
 * - a dark logo on white; a light (white) logo on the brand colour, or dark grey when that colour is light too;
 * - a logo with its own solid background on that background (its corner colour), so it looks like one tile.
 * Sizes: favicon 64 and the 192 / 512 home-screen icons are rounded tiles; "maskable" (512) fills the square and keeps
 * the logo inside the middle 80% circle Android may cut it to; "apple" (180) fills the square (iOS rounds it itself).
 * Public: only files in the project's public Storage buckets that hold logos are read, nothing else.
 */
import sharp from "sharp";
import type { AppIconKind } from "./app-brand";
import { EMAIL_LOGO_DARK_PANEL, EMAIL_LOGO_MAX_BYTES, emailLogoOriginal, logoTone } from "./email-logo-image";

type Spec = { size: number; /** Logo box, as a share of the side. */ box: number; /** Corner radius, as a share of the side. */ radius: number };
export const APP_ICON_SPECS: Record<AppIconKind, Spec> = {
  favicon: { size: 64, box: 0.8, radius: 0.22 },
  "192": { size: 192, box: 0.7, radius: 0.22 },
  "512": { size: 512, box: 0.7, radius: 0.22 },
  maskable: { size: 512, box: 0.56, radius: 0 },
  apple: { size: 180, box: 0.72, radius: 0 },
};

const hexRgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as [number, number, number];
const luminance = (r: number, g: number, b: number) => (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
const toHex = (r: number, g: number, b: number) => `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;

/** The tile colour behind a logo (see above). */
export function appIconBackground(tone: "dark" | "light" | "opaque", brandColor: string, corner: [number, number, number]): string {
  if (tone === "opaque") return toHex(...corner);
  if (tone === "dark") return "#ffffff";
  return luminance(...hexRgb(brandColor)) < 0.6 ? brandColor : EMAIL_LOGO_DARK_PANEL;
}

/** One icon (PNG) from the logo's bytes. */
export async function appIconImage(bytes: Uint8Array, kind: AppIconKind, brandColor: string): Promise<Buffer> {
  const { size, box, radius } = APP_ICON_SPECS[kind];
  const inner = Math.round(size * box);
  const { data, info } = await sharp(bytes, { limitInputPixels: 40_000_000 })
    .rotate()
    .resize(inner, inner, { fit: "inside" })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const raw = { data, width: info.width, height: info.height };
  const tone = logoTone(raw);
  const fill = appIconBackground(tone, brandColor, [data[0]!, data[1]!, data[2]!]);
  const r = Math.round(size * radius);
  const tile = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="${size}" height="${size}" rx="${r}" ry="${r}" fill="${fill}"/></svg>`,
  );
  const logo = await sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer();
  return sharp(tile)
    .composite([{ input: logo, left: Math.round((size - info.width) / 2), top: Math.round((size - info.height) / 2) }])
    .png({ compressionLevel: 9 })
    .toBuffer();
}

/** Fetches the logo from Storage (5 MB at most) and draws the icon; null when it can't be read. */
export async function fetchAppIcon(path: string, kind: AppIconKind, brandColor: string, fetcher: typeof fetch = fetch): Promise<Buffer | null> {
  const url = emailLogoOriginal(path);
  if (!url) return null;
  const res = await fetcher(url, { signal: AbortSignal.timeout(8000), redirect: "error" }).catch(() => null);
  if (!res?.ok) return null;
  if (Number(res.headers.get("content-length") ?? 0) > EMAIL_LOGO_MAX_BYTES) return null;
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.byteLength === 0 || bytes.byteLength > EMAIL_LOGO_MAX_BYTES) return null;
  return appIconImage(bytes, kind, brandColor).catch(() => null);
}
