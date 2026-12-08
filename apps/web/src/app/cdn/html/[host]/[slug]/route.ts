import { domainCacheTag, getPublishedPage, isRouteHost, publishedPageTracking, PUBLIC_PAGE_REVALIDATE, resolveDomain, siteCacheTag } from "@asr/core";
import { getDatabase, withAnon } from "@asr/db";
import { tagPublicRender } from "@/lib/public-cache";
import { siteHeaders } from "@/lib/site-html";
import { siteHtmlDocument } from "@/lib/site-page-html";

// The edge-cached copy of a website page on a client's own domain (docs/FUNNELS.md "Speed").
export const dynamic = "force-static";
export const revalidate = 3600;
export const dynamicParams = true;
export function generateStaticParams() {
  return [];
}

/**
 * A website page (a whole HTML document) on its client's own domain, the same for every visitor, so it's served from the
 * edge cache near them without running a function. Only the proxy sends visits here (it refuses /cdn/ addresses asked
 * for directly), for a host it found the page on: the page always runs on the client's own domain (its own origin,
 * with tracking code). The visitor's tracking comes from the proxy's short-lived cookie; split tests, thank-you pages
 * and watch links are rendered per visit by /site.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ host: string; slug: string }> }) {
  const p = await params;
  const host = decodeURIComponent(p.host).toLowerCase();
  const notFound = () => new Response("<!doctype html><title>Not found</title><p>This page isn't available.</p>", { status: 404, headers: cacheableHeaders() });
  if (!isRouteHost(host) || !/^[a-z0-9-]{1,64}$/.test(p.slug)) return notFound();
  const found = await withAnon(getDatabase(), async (tx) => {
    const site = await resolveDomain(tx, host);
    if (!site) return null;
    const page = await getPublishedPage(tx, site.subAccountId, p.slug);
    return page?.content.html ? { subAccountId: site.subAccountId, page, tracking: await publishedPageTracking(tx, page.id) } : { subAccountId: site.subAccountId, page: null, tracking: null };
  });
  await tagPublicRender([domainCacheTag(host), ...(found ? [siteCacheTag(found.subAccountId)] : [])], found?.page ? PUBLIC_PAGE_REVALIDATE : 300);
  if (!found?.page) return notFound();
  const html = await siteHtmlDocument({ page: found.page, tracking: found.tracking, clientDomain: true, fields: {} });
  return new Response(html, { status: 200, headers: cacheableHeaders() });
}

/** The page's headers without "no-store": the edge keeps it (until its tags are purged or it's an hour old). */
function cacheableHeaders() {
  const { "cache-control": _noStore, ...rest } = siteHeaders({}, { clientDomain: true });
  return rest;
}
