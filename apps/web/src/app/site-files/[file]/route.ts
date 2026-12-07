import { domainSiteFiles, robotsTxt, sitemapXml } from "@asr/core/site-redirects";
import { getDatabase, withAnon } from "@asr/db";
import { isAppHost, requestHost } from "@/lib/hosts";

export const dynamic = "force-dynamic";

/**
 * /robots.txt and /sitemap.xml on a client's own domain (the proxy rewrites them here; docs/FUNNELS.md "Sitemap,
 * robots.txt and redirects"). Only published pages are listed; the robots text is the domain's own or "allow all".
 */
export async function GET(request: Request, { params }: { params: Promise<{ file: string }> }) {
  const { file } = await params;
  const host = requestHost(request.headers);
  if ((file !== "robots.txt" && file !== "sitemap.xml") || isAppHost(host)) return new Response("Not found", { status: 404 });
  const files = await withAnon(getDatabase(), (tx) => domainSiteFiles(tx, host)).catch(() => null);
  if (!files) return new Response("Not found", { status: 404 });
  const cache = "public, max-age=300, s-maxage=300";
  if (file === "robots.txt") return new Response(robotsTxt(files, host), { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": cache } });
  return new Response(sitemapXml(files, host), { headers: { "content-type": "application/xml; charset=utf-8", "cache-control": cache } });
}
