import { buildTrackingParts, decodeFields, FORMS_SCRIPT_TAG, usesFormsScript, getPublishedPageForVisitor, injectTrackerIntoHtml, injectTrackingIntoHtml, pageEventToken, publishedPageTracking, renderSiteHtml, THANK_YOU_PARAM, thankYouPixelEvent, trackerScript, TRACKING_HEADER } from "@asr/core";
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
  // The native tracker first (it fills every form's tracking inputs), then the Pixel and custom code.
  const withCode = injectTrackingIntoHtml(renderSiteHtml(page.content.html, page.id), buildTrackingParts(tracking, page.content, paid ? [paid] : []));
  // Custom forms, pop-up buttons and embeds (docs/CUSTOM-PAGES.md) get the forms script, right after the tracker.
  const tracker = trackerScript(fields, { autofill: true, pageToken: pageEventToken(page.id), lead: tracking?.lead !== false, names: tracking?.names });
  const html = injectTrackerIntoHtml(withCode, usesFormsScript(page.content.html) ? `${tracker}\n${FORMS_SCRIPT_TAG}` : tracker);
  return new Response(html, { headers: siteHeaders({}, { clientDomain }) });
}
