import { BOOKING_PAGE_REVALIDATE, getPublishedPage, pageAbRunning, PUBLIC_PAGE_REVALIDATE, siteCacheTag } from "@asr/core";
import { pageSlugRedirect } from "@asr/core/domains";
import { getDatabase, withAnon } from "@asr/db";
import { abScript } from "@/lib/edge-docs";
import { isLightPage, litePageDocument } from "@/lib/page-lite-document";
import { tagPublicRender } from "@/lib/public-cache";

// A light page's app address (/p/<account>/<slug>), from the edge cache (docs/FUNNELS.md "Speed (edge cache)"): what
// accounts without their own domain share, for every funnel type. The proxy sends plain visits here (it refuses /cdn/
// addresses asked for directly, and keeps per-visit renders for split-test visitors, thank-you pages and watch links).
// No Meta Pixel or custom code on the app's addresses; the visitor's tracking comes from the proxy's short-lived cookie.
export const dynamic = "force-static";
export const revalidate = 3600;
export const dynamicParams = true;
export function generateStaticParams() {
  return [];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export async function GET(_request: Request, { params }: { params: Promise<{ subAccountId: string; slug: string }> }) {
  const started = performance.now();
  const { subAccountId, slug } = await params;
  const timing = () => `render;dur=${Math.round(performance.now() - started)};desc="cached copy made ${new Date().toISOString()}"`;
  if (!UUID.test(subAccountId) || !/^[a-z0-9-]{1,64}$/.test(slug)) return missing(timing());
  // A database failure throws: nothing is cached, and the next visit tries again.
  const found = await withAnon(getDatabase(), async (tx) => {
    const page = await getPublishedPage(tx, subAccountId, slug);
    return page ? { page, ab: await pageAbRunning(tx, page.id), to: null } : { page: null, ab: false, to: await pageSlugRedirect(tx, subAccountId, slug) };
  });
  const booking = !!found.page && found.page.content.sections.some((s) => s.type === "booking");
  await tagPublicRender([siteCacheTag(subAccountId)], !found.page ? 300 : booking ? BOOKING_PAGE_REVALIDATE : PUBLIC_PAGE_REVALIDATE);
  // An address that just changed (the proxy keeps a page's kind for a few seconds; after that it answers the 308 itself).
  if (found.to) return new Response(null, { status: 308, headers: { location: `/p/${subAccountId}/${found.to}`, "server-timing": timing() } });
  // The proxy only sends light pages here; anything else (it changed seconds ago) is drawn per visit at /p again soon.
  if (!found.page || !isLightPage(found.page.content)) return missing(timing());
  const doc = await litePageDocument({ subAccountId, page: found.page, clientDomain: false, cached: true, appHost: true });
  // A running split test: this copy is the original version; a visitor's first view moves them onto the proxy, which
  // picks their version on every view after (lib/edge-docs.ts).
  const body = found.ab ? addToHead(doc, abScript(`/p/${subAccountId}/${slug}`)) : doc;
  return new Response(body, { status: 200, headers: { ...LIGHT_HEADERS, "server-timing": timing() } });
}

const LIGHT_HEADERS: Record<string, string> = { "content-type": "text/html; charset=utf-8", "x-content-type-options": "nosniff", "referrer-policy": "strict-origin-when-cross-origin" };

const missing = (timing: string) =>
  new Response('<!doctype html><meta charset="utf-8"><title>Not found</title><p>This page isn\'t available.</p>', { status: 404, headers: { ...LIGHT_HEADERS, "server-timing": timing } });

/** Right after <head> (or at the top). */
function addToHead(doc: string, tag: string) {
  const head = /<head(?:\s[^>]*)?>/i.exec(doc);
  return head ? doc.slice(0, head.index + head[0].length) + tag + doc.slice(head.index + head[0].length) : tag + doc;
}
