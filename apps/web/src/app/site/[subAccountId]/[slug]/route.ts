import { buildTrackingParts, getPublishedPage, injectTrackingIntoHtml, publishedPageTracking, renderSiteHtml } from "@asr/core";
import { getDatabase, withAnon } from "@asr/db";
import { isOwnClientDomain, requestHost } from "@/lib/hosts";
import { siteHeaders } from "@/lib/site-html";

export const dynamic = "force-dynamic";

/**
 * A published website page (a whole HTML document), served as written inside a sandbox, with the
 * site's, funnel's and page's tracking (Meta Pixel, head / body code) added. On the client's own
 * verified domain the sandbox keeps the page's origin so tracking cookies work; on the app's
 * addresses it stays opaque.
 */
export async function GET(request: Request, { params }: { params: Promise<{ subAccountId: string; slug: string }> }) {
  const { subAccountId, slug } = await params;
  const page = await withAnon(getDatabase(), (tx) => getPublishedPage(tx, subAccountId, slug)).catch(() => null);
  if (!page?.content.html) return new Response("<!doctype html><title>Not found</title><p>This page isn't available.</p>", { status: 404, headers: siteHeaders() });
  const [clientDomain, tracking] = await Promise.all([
    isOwnClientDomain(requestHost(request.headers), subAccountId),
    withAnon(getDatabase(), (tx) => publishedPageTracking(tx, page.id)).catch(() => null),
  ]);
  const html = injectTrackingIntoHtml(renderSiteHtml(page.content.html, page.id), buildTrackingParts(tracking, page.content));
  return new Response(html, { headers: siteHeaders({}, { clientDomain }) });
}
