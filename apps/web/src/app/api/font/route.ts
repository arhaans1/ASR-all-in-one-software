import { FONT_USER_AGENT, gstaticFontUrl } from "@asr/core/html-fonts";

export const dynamic = "force-dynamic";

// A font file's address names exactly one file (Google's kit or file id), so browsers and the CDN keep it for a year.
const KEEP = "public, max-age=31536000, s-maxage=31536000, immutable";
const MAX_BYTES = 2 * 1024 * 1024;

/**
 * A Google Fonts file, served from the page's own address (docs/FUNNELS.md "Speed"; `?u=<path on fonts.gstatic.com>`,
 * written by lib/html-fonts). The page needs no connection to Google, and the CDN keeps each file. Only Google's font
 * files: anything else is a 404.
 */
export async function GET(request: Request) {
  const upstream = gstaticFontUrl(new URL(request.url).searchParams.get("u"));
  const missing = (seconds: number) => new Response("Not found", { status: 404, headers: { "cache-control": `public, s-maxage=${seconds}` } });
  if (!upstream) return missing(3600);
  const res = await fetch(upstream, { headers: { "user-agent": FONT_USER_AGENT }, signal: AbortSignal.timeout(10_000) }).catch(() => null);
  if (!res?.ok) return missing(60);
  const type = res.headers.get("content-type") ?? "";
  if (!/^font\/|^application\/(?:font|x-font|octet-stream)/.test(type)) {
    await res.body?.cancel().catch(() => undefined);
    return missing(60);
  }
  const bytes = await res.arrayBuffer();
  if (bytes.byteLength > MAX_BYTES) return missing(60);
  return new Response(bytes, {
    headers: {
      "content-type": type.startsWith("font/") ? type : "font/woff2",
      "cache-control": KEEP,
      // Fonts are always fetched in CORS mode (preloads too).
      "access-control-allow-origin": "*",
      "x-content-type-options": "nosniff",
    },
  });
}
