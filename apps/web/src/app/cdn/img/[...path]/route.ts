import { supabaseEnv } from "@/lib/supabase/env";

export const dynamic = "force-dynamic";

// A copy's address names one file that never changes, so browsers and the CDN keep it for a year (Vercel's CDN stores a
// function's answer only with s-maxage; CDN-Cache-Control says the same to the CDN alone). No Vary and no cookie: one
// cached copy serves every visitor.
const KEEP = "public, max-age=31536000, s-maxage=31536000, immutable";
const CDN_KEEP = "public, max-age=31536000, immutable";
const COPY = /^[A-Za-z0-9][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9][A-Za-z0-9_.-]*)*\.w\d{2,4}\.webp$/;
const MAX_BYTES = 5 * 1024 * 1024;

const notFound = (seconds: number) => new Response("Not found", { status: 404, headers: { "cache-control": `public, s-maxage=${seconds}` } });
const unavailable = () => new Response("Try again", { status: 502, headers: { "cache-control": "no-store" } });

/**
 * A stored WebP copy of a Library image (`/_img/media/<path>.w<width>.webp` is rewritten here; next.config.ts
 * `imageVariantRewrites`, packages/core/src/image-variants.ts). It passes the media bucket's public file through without
 * Supabase's cookie, so the CDN keeps it: storage's own CDN adds a bot-management cookie to every answer, and Vercel's
 * CDN never stores an answer that sets a cookie. Only copy names are served, so this is no general path into storage.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ path: string[] }> }) {
  const path = (await params).path.join("/");
  if (!COPY.test(path)) return notFound(3600);
  const res = await fetch(`${supabaseEnv().url.replace(/\/+$/, "")}/storage/v1/object/public/media/${path}`, {
    cache: "no-store",
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null);
  if (!res) return unavailable();
  // A copy that isn't there (its image was removed): pages only list copies that were made, so this rarely changes.
  if (res.status === 400 || res.status === 404) return notFound(600);
  const length = Number(res.headers.get("content-length") ?? 0);
  if (!res.ok || res.headers.get("content-type") !== "image/webp" || length > MAX_BYTES) {
    await res.body?.cancel().catch(() => undefined);
    return res.ok ? notFound(60) : unavailable();
  }
  const bytes = await res.arrayBuffer();
  if (bytes.byteLength > MAX_BYTES) return notFound(60);
  return new Response(bytes, { headers: { "content-type": "image/webp", "cache-control": KEEP, "cdn-cache-control": CDN_KEEP, "x-content-type-options": "nosniff" } });
}
