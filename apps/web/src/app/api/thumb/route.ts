import { isThumbWidth, makeThumbnail, r2PublicBase, THUMB_MAX_BYTES, thumbnailSource } from "@asr/core";
import { supabaseEnv } from "@/lib/supabase/env";

export const dynamic = "force-dynamic";

// Image addresses are content-hashed (a changed image gets a new file name), so browsers and the CDN keep each copy for
// a year (Vercel's CDN only stores a function's answer with s-maxage).
const KEEP = "public, max-age=31536000, s-maxage=31536000, immutable";

/**
 * A small WebP preview of a public image in the project's own storage (`?src=<public file URL>&w=160|320|640|960|1280|1920`),
 * for the Library grid, the media picker and published pages' resized images (srcset). The CDN keeps each one, so an
 * image is resized once per width. The files are public already; anything that isn't one of them, or can't be resized
 * (SVG, too big), is sent to the original instead.
 */
export async function GET(request: Request) {
  const q = new URL(request.url).searchParams;
  const width = Number(q.get("w"));
  const src = thumbnailSource(supabaseEnv().url, q.get("src") ?? "", r2PublicBase());
  if (!src || !isThumbWidth(width)) return new Response("Not found", { status: 404, headers: { "cache-control": "public, s-maxage=300" } });
  const original = () => new Response(null, { status: 302, headers: { location: src, "cache-control": KEEP } });
  const res = await fetch(src, { signal: AbortSignal.timeout(10_000) }).catch(() => null);
  if (!res?.ok) return new Response("Not found", { status: 404, headers: { "cache-control": "public, s-maxage=60" } });
  const type = res.headers.get("content-type") ?? "";
  const length = Number(res.headers.get("content-length") ?? 0);
  if (!type.startsWith("image/") || type.includes("svg") || type.includes("gif") || length > THUMB_MAX_BYTES) {
    await res.body?.cancel().catch(() => undefined);
    return original();
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.byteLength > THUMB_MAX_BYTES) return original();
  const thumb = await makeThumbnail(bytes, width);
  if (!thumb) return original();
  return new Response(new Blob([thumb as Uint8Array<ArrayBuffer>], { type: "image/webp" }), {
    headers: { "content-type": "image/webp", "cache-control": KEEP, "x-content-type-options": "nosniff" },
  });
}
