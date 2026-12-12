import { builtInAppIcon, parseAppIconQuery } from "@asr/core";
import { fetchAppIcon } from "@asr/core/app-icon";

/**
 * The installed app's icons and favicon drawn from an agency's logo (docs/ARCHITECTURE.md "Installed app branding").
 * Public; it reads only files in the project's public Storage. Logo paths are unique per upload, so icons are cached
 * for good; a logo that can't be read sends the built-in icon for a short while instead.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const q = parseAppIconQuery(url.searchParams);
  if (!q) return new Response("Not found", { status: 404 });
  const png = await fetchAppIcon(q.path, q.kind, q.color);
  if (!png) {
    return new Response(null, { status: 307, headers: { location: new URL(builtInAppIcon(q.kind), url).toString(), "cache-control": "public, max-age=300" } });
  }
  return new Response(new Uint8Array(png), {
    headers: { "content-type": "image/png", "cache-control": "public, max-age=31536000, s-maxage=31536000, immutable" },
  });
}
