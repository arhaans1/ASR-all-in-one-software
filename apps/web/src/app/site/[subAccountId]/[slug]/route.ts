import { decodeFields, getPublishedPageForVisitor, publishedPageTracking, THANK_YOU_PARAM, thankYouPixelEvent, TRACKING_HEADER } from "@asr/core";
import { NOT_FOUND_PAGE_HEADER } from "@asr/core/site-redirects";
import { getDatabase, withAnon, withService } from "@asr/db";
import { isOwnClientDomain, requestHost } from "@/lib/hosts";
import { siteHeaders } from "@/lib/site-html";
import { siteHtmlDocument } from "@/lib/site-page-html";

export const dynamic = "force-dynamic";

/**
 * A published website page (a whole HTML document), served as written inside a sandbox, with the
 * site's, funnel's and page's tracking (Meta Pixel, head / body code) added, and the native tracker
 * (window.asrTracking; tracking inputs on every form, docs/FORMS.md "Tracking"). On the client's own
 * verified domain the sandbox keeps the page's origin so tracking cookies work; on the app's
 * addresses it stays opaque. After a payment (?asr_ty=<signed reference>) the Pixel also fires the browser
 * Purchase / Subscribe / StartTrial with the server event's id (docs/FUNNELS.md "Meta events").
 *
 * Rendered for each visit: the app's addresses, split tests, thank-you pages and domain 404 pages. Plain visits to a
 * client's domain come from the edge cache instead (/cdn/html, docs/FUNNELS.md "Speed").
 */
export async function GET(request: Request, { params }: { params: Promise<{ subAccountId: string; slug: string }> }) {
  const { subAccountId, slug } = await params;
  const fields = decodeFields(request.headers.get(TRACKING_HEADER));
  // A running split test shows this visitor their variant at this address (docs/FUNNELS.md "A/B tests").
  const page = await withAnon(getDatabase(), (tx) => getPublishedPageForVisitor(tx, subAccountId, slug, fields.visitor_id)).catch(() => null);
  if (!page?.content.html) return new Response("<!doctype html><title>Not found</title><p>This page isn't available.</p>", { status: 404, headers: siteHeaders() });
  const ref = new URL(request.url).searchParams.get(THANK_YOU_PARAM);
  const [clientDomain, tracking, paid] = await Promise.all([
    isOwnClientDomain(requestHost(request.headers), subAccountId),
    withAnon(getDatabase(), (tx) => publishedPageTracking(tx, page.id)).catch(() => null),
    ref ? thankYouPixelEvent((fn) => withService(getDatabase(), fn), ref, subAccountId).catch(() => null) : null,
  ]);
  // Shown as the domain's 404 page (set by the proxy only): still a 404, kept out of search results.
  const notFound = request.headers.get(NOT_FOUND_PAGE_HEADER) === `${subAccountId}/${slug}`;
  const html = siteHtmlDocument({ page, tracking, paid, clientDomain, notFound, fields });
  return new Response(html, { status: notFound ? 404 : 200, headers: siteHeaders({}, { clientDomain }) });
}
