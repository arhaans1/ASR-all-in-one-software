import { isPortalKey, portalRoute, portalRouteTag, type PortalRoute } from "@asr/core";
import { getDatabase, withAnon } from "@asr/db";
import { tagPublicRender } from "@/lib/public-cache";

// An edge-cached answer, purged when the account's portal address changes (docs/COURSES.md "Portal address").
export const dynamic = "force-static";
export const revalidate = 3600;
export const dynamicParams = true;
export function generateStaticParams() {
  return [];
}

/**
 * Which client account and portal /learn/<key> (a portal address name or a portal's id) belongs to, and its address name: what
 * the proxy, which runs at the edge far from the database, needs to show the portal at /learn/<slug> and send old
 * /learn/<id> visits there. Public: the same as visiting the address.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ key: string }> }) {
  const key = (await params).key.toLowerCase();
  if (!isPortalKey(key)) return Response.json({ subAccountId: null, slug: null, portalId: null } satisfies PortalRoute, { status: 404 });
  // A database failure throws: the error isn't cached, and the proxy leaves the address as it is.
  const found = await withAnon(getDatabase(), (tx) => portalRoute(tx, key));
  const route: PortalRoute = { subAccountId: found?.subAccountId ?? null, slug: found?.slug ?? null, portalId: found?.portalId ?? null };
  // Purged by the account's id or the portal's (docs/MULTI-PORTAL.md), and by the address name.
  const tags = [portalRouteTag(key), ...(route.subAccountId ? [portalRouteTag(route.subAccountId)] : []), ...(route.portalId && route.portalId !== route.subAccountId ? [portalRouteTag(route.portalId)] : [])];
  await tagPublicRender(tags, route.subAccountId ? 3600 : 300);
  return Response.json(route, { status: route.subAccountId ? 200 : 404 });
}
