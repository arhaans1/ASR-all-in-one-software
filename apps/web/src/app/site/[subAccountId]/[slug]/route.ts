import { buildTrackingParts, decodeFields, FORMS_SCRIPT_TAG, usesFormsScript, getPublishedPageForVisitor, injectTrackerIntoHtml, injectTrackingIntoHtml, pageEventToken, publishedPageTracking, renderSiteHtml, THANK_YOU_PARAM, thankYouPixelEvent, trackerScript, TRACKING_HEADER } from "@asr/core";
import { NOT_FOUND_PAGE_HEADER } from "@asr/core/site-redirects";
import { getDatabase, withAnon, withService } from "@asr/db";
import { isOwnClientDomain, requestHost } from "@/lib/hosts";
import { siteHeaders } from "@/lib/site-html";

export const dynamic = "force-dynamic";

/**
 * A published website page (a whole HTML document), served as written inside a sandbox, with the
 * site's, funnel's and page's tracking (Meta Pixel, head / body code) added, and the native tracker
 * (window.asrTracking; tracking inputs on every form, docs/FORMS.md "Tracking"). On the client's own
 * verified domain the sandbox keeps the page's origin so tracking cookies work; on the app's
 * addresses it stays opaque. After a payment (?asr_ty=<signed reference>) the Pixel also fires the browser
 * Purchase / Subscribe / StartTrial with the server event's id (docs/FUNNELS.md "Meta events").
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
  let withCode = injectTrackingIntoHtml(renderSiteHtml(page.content.html, page.id), buildTrackingParts(tracking, page.content, paid ? [paid] : []));
  // On a client's domain: the domain's favicon unless the page names its own (docs/FUNNELS.md "Site settings").
  if (clientDomain && !/<link[^>]+rel=["']?(?:shortcut )?icon/i.test(withCode)) withCode = addToHead(withCode, '<link rel="icon" href="/site-icon">');
  // Shown as the domain's 404 page (set by the proxy only): still a 404, kept out of search results.
  const notFound = request.headers.get(NOT_FOUND_PAGE_HEADER) === `${subAccountId}/${slug}`;
  if (notFound || page.content.seo?.noindex) withCode = addToHead(withCode, '<meta name="robots" content="noindex">');
  // The native tracker goes first in <head> (it fills every form's tracking inputs), then the Pixel and custom code.
  // Custom forms, pop-up buttons and embeds (docs/CUSTOM-PAGES.md) get the forms script, right after the tracker.
  const tracker = trackerScript(fields, { autofill: true, pageToken: pageEventToken(page.id), lead: tracking?.lead !== false, names: tracking?.names });
  const html = injectTrackerIntoHtml(withCode, usesFormsScript(page.content.html) ? `${tracker}\n${FORMS_SCRIPT_TAG}` : tracker);
  return new Response(html, { status: notFound ? 404 : 200, headers: siteHeaders({}, { clientDomain }) });
}

/** Puts a tag at the start of <head> (or of the document when it has none). */
function addToHead(html: string, tag: string) {
  const head = /<head(?:\s[^>]*)?>/i.exec(html);
  return head ? html.slice(0, head.index + head[0].length) + tag + html.slice(head.index + head[0].length) : tag + html;
}
