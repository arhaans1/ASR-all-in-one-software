import { domainCacheTag, getPublishedPage, HOME_ROUTE_SLUG, isRouteHost, isRouteSlug, pageAbRunning, popupProductIds, PUBLIC_PAGE_REVALIDATE, resolveDomain, siteCacheTag, type SiteRoute } from "@asr/core";
import { getDatabase, withAnon } from "@asr/db";
import { isAppHost } from "@/lib/hosts";
import { isPagesHost } from "@/lib/pages-origin";
import { tagPublicRender } from "@/lib/public-cache";

// An edge-cached answer, refreshed when the account's pages or domains change (docs/FUNNELS.md "Speed").
export const dynamic = "force-static";
export const revalidate = 3600;
export const dynamicParams = true;
export function generateStaticParams() {
  return [];
}

/**
 * Which client account and page live at <host>/<slug> ("_" is the home page): what the proxy, which runs at the edge far
 * from the database, needs to send a visit to a client's domain to its page. Public: the same as visiting the address.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ host: string; slug: string }> }) {
  const p = await params;
  const host = decodeURIComponent(p.host).toLowerCase();
  const asked = p.slug;
  if (!isRouteHost(host) || !isRouteSlug(asked)) return Response.json({ subAccountId: null, slug: null, kind: null, dynamic: false } satisfies SiteRoute, { status: 404 });
  if (isAppHost(host) || isPagesHost(host)) return Response.json({ subAccountId: null, slug: null, kind: null, dynamic: false } satisfies SiteRoute);
  // A database failure throws: the error isn't cached, and the proxy falls back to looking the visit up itself.
  const route = await withAnon(getDatabase(), async (tx): Promise<SiteRoute> => {
    const site = await resolveDomain(tx, host);
    if (!site) return { subAccountId: null, slug: null, kind: null, dynamic: false };
    // The member portal's domain: the proxy sends every visit to the portal.
    if (site.purpose === "portal") return { subAccountId: site.subAccountId, slug: null, kind: null, dynamic: false, portal: true, portalId: site.portalId ?? site.subAccountId };
    const slug = asked === HOME_ROUTE_SLUG ? site.homeSlug : asked;
    if (!slug) return { subAccountId: site.subAccountId, slug: null, kind: null, dynamic: false };
    const page = await getPublishedPage(tx, site.subAccountId, slug);
    if (!page) return { subAccountId: site.subAccountId, slug, kind: null, dynamic: false };
    const html = !!page.content.html;
    // A paid video's watch page checks each buyer's link; a running split test picks each visitor's version.
    const personal = !html && (page.content.sections ?? []).some((s) => s.type === "vsl_watch");
    const light = !html && process.env.PAGE_LITE !== "off" && !(page.content.sections ?? []).some((s) => s.type === "checkout") && !popupProductIds(page.content).length;
    return { subAccountId: site.subAccountId, slug, kind: html ? "html" : "sections", dynamic: personal || (await pageAbRunning(tx, page.id)), ...(light ? { light } : {}) };
  });
  await tagPublicRender([domainCacheTag(host), ...(route.subAccountId ? [siteCacheTag(route.subAccountId)] : [])], route.kind ? PUBLIC_PAGE_REVALIDATE : 300);
  return Response.json(route);
}
