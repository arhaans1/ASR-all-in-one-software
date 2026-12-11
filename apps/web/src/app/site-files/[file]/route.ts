import { domainSettings, domainSiteFiles, robotsTxt, sitemapXml } from "@asr/core/site-redirects";
import { getDatabase, withAnon } from "@asr/db";
import { isAppHost, requestHost } from "@/lib/hosts";

export const dynamic = "force-dynamic";

const notFound = () => new Response("Not found", { status: 404 });

/**
 * /robots.txt, /sitemap.xml and /site-icon on a client's own domain (the proxy rewrites them here; docs/FUNNELS.md
 * "Sitemap, robots.txt and redirects" and "Site settings"). Only published pages are listed; the robots text is the
 * domain's own or "allow all"; the icon redirects to the domain's favicon.
 */
export async function GET(request: Request, { params }: { params: Promise<{ file: string }> }) {
  const { file } = await params;
  const host = requestHost(request.headers);
  if (isAppHost(host)) return notFound();
  if (file === "icon") {
    const settings = await withAnon(getDatabase(), (tx) => domainSettings(tx, host)).catch(() => undefined);
    if (settings === undefined) return notFound();
    // Cached by the CDN for an hour either way (also "no icon"), so a first visit doesn't wait for a function.
    const cache = { "cache-control": "public, max-age=3600", "cdn-cache-control": "max-age=3600" };
    return settings?.favicon
      ? new Response(null, { status: 302, headers: { location: settings.favicon, ...cache } })
      : new Response("Not found", { status: 404, headers: cache });
  }
  if (file !== "robots.txt" && file !== "sitemap.xml") return notFound();
  const files = await withAnon(getDatabase(), (tx) => domainSiteFiles(tx, host)).catch(() => null);
  if (!files) return notFound();
  const cache = "public, max-age=300, s-maxage=300";
  if (file === "robots.txt") return new Response(robotsTxt(files, host), { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": cache } });
  return new Response(sitemapXml(files, host), { headers: { "content-type": "application/xml; charset=utf-8", "cache-control": cache } });
}
