import { fetchEmailLogoImage, parseEmailLogoQuery } from "@asr/core/email-logo-image";

/**
 * Email logo images (docs/ARCHITECTURE.md "Email logos in dark mode"): a stored logo on its own opaque rounded panel
 * (t=badge, the default), so Gmail's dark mode can't darken it, or its automatic dark-mode copy (t=dark). Public; it
 * reads only files in the project's public Storage. Logo paths are unique per upload, so images are cached for good
 * (the CDN and Gmail's image proxy).
 */
export async function GET(request: Request) {
  const q = parseEmailLogoQuery(new URL(request.url).searchParams);
  if (!q) return new Response("Not found", { status: 404 });
  const png = await fetchEmailLogoImage(q.path, q.kind);
  if (!png) return new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
  return new Response(new Uint8Array(png), {
    headers: { "content-type": "image/png", "cache-control": "public, max-age=31536000, s-maxage=31536000, immutable" },
  });
}
