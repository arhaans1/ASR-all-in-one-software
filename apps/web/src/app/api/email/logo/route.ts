import { fetchEmailLogoBadge, parseEmailLogoQuery } from "@asr/core/email-logo-image";

/**
 * The email logo badge (docs/ARCHITECTURE.md "Email logos in dark mode"): a stored logo flattened onto a white
 * rounded rectangle, so Gmail's dark mode can't darken it. Public; it reads only files in the project's public
 * Storage. Logo paths are unique per upload, so the badge is cached for good (the CDN and Gmail's image proxy).
 */
export async function GET(request: Request) {
  const path = parseEmailLogoQuery(new URL(request.url).searchParams);
  if (!path) return new Response("Not found", { status: 404 });
  const png = await fetchEmailLogoBadge(path);
  if (!png) return new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });
  return new Response(new Uint8Array(png), {
    headers: { "content-type": "image/png", "cache-control": "public, max-age=31536000, s-maxage=31536000, immutable" },
  });
}
