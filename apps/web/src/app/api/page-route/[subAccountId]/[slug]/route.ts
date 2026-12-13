import { getPublishedPage, popupProductIds, PUBLIC_PAGE_REVALIDATE, siteCacheTag, type PageRoute } from "@asr/core";
import { getDatabase, withAnon } from "@asr/db";
import { tagPublicRender } from "@/lib/public-cache";

// An edge-cached answer, refreshed when the account's pages change (docs/FUNNELS.md "Speed").
export const dynamic = "force-static";
export const revalidate = 3600;
export const dynamicParams = true;
export function generateStaticParams() {
  return [];
}

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SLUG = /^[a-z0-9-]{1,64}$/;

/**
 * What lives at /p/<account>/<slug>: a website (HTML) page or one built from sections, and whether that one renders light
 * (no Order form or Order confirmation section). The proxy asks this instead of the database, so a burst of visitors on
 * fresh proxy instances asks the edge, not the database. Public: the same as visiting the address.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ subAccountId: string; slug: string }> }) {
  const { subAccountId, slug } = await params;
  if (!ID.test(subAccountId) || !SLUG.test(slug)) return Response.json({ kind: null, light: false } satisfies PageRoute, { status: 404 });
  // A database failure throws: the error isn't cached, and the proxy falls back to looking the visit up itself.
  const route = await withAnon(getDatabase(), async (tx): Promise<PageRoute> => {
    const page = await getPublishedPage(tx, subAccountId, slug);
    if (!page) return { kind: null, light: false };
    if (page.content.html) return { kind: "html", light: false };
    const heavy = (page.content.sections ?? []).some((s) => s.type === "checkout" || s.type === "orderConfirmation") || popupProductIds(page.content).length > 0;
    return { kind: "sections", light: process.env.PAGE_LITE !== "off" && !heavy };
  });
  // Publishing or a change to the account's pages purges this tag; nothing live here is asked again within 5 minutes.
  await tagPublicRender([siteCacheTag(subAccountId)], route.kind ? PUBLIC_PAGE_REVALIDATE : 300);
  return Response.json(route);
}
