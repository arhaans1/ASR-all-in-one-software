import { decodeFields, getPublishedPageForVisitor, openVslWatch, publishedPageTracking, THANK_YOU_PARAM, thankYouPixelEvent, TRACKING_HEADER, VSL_WATCH_PARAM } from "@asr/core";
import { pageSlugRedirect } from "@asr/core/domains";
import { NOT_FOUND_PAGE_HEADER } from "@asr/core/site-redirects";
import { getDatabase, withAnon, withService } from "@asr/db";
import { onClientDomain } from "@/lib/cdn-internal";
import { isAppHost, requestHost } from "@/lib/hosts";
import { litePageDocument } from "@/lib/page-lite-document";
import { siteHeaders } from "@/lib/site-html";
import { siteHtmlDocument } from "@/lib/site-page-html";
import { vslClient, vslCookies, vslTokenRedirect } from "@/lib/vsl-pass";
import { unlockedContent, unlockedPlayer } from "@/lib/vsl-reveal";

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
 *
 * Pages built from sections that can be light (lib/page-lite-document.ts) come here too for a visit of their own (a split
 * test, a thank-you page, a paid video's watch link): the proxy sends them here instead of the Next.js page /p.
 */
export async function GET(request: Request, { params }: { params: Promise<{ subAccountId: string; slug: string }> }) {
  const started = performance.now();
  const { subAccountId, slug } = await params;
  const fields = decodeFields(request.headers.get(TRACKING_HEADER));
  // A running split test shows this visitor their variant at this address (docs/FUNNELS.md "A/B tests").
  const page = await withAnon(getDatabase(), (tx) => getPublishedPageForVisitor(tx, subAccountId, slug, fields.visitor_id)).catch(() => null);
  const pageMs = performance.now() - started;
  if (!page) {
    // An old address (the proxy usually answers these first, with a 308, but it keeps a page's kind for a few seconds).
    const to = await withAnon(getDatabase(), (tx) => pageSlugRedirect(tx, subAccountId, slug)).catch(() => null);
    if (to) return new Response(null, { status: 308, headers: { location: onClientDomain(request.headers, subAccountId) ? `/${to}` : `/p/${subAccountId}/${to}`, "cache-control": "no-store" } });
    return new Response("<!doctype html><title>Not found</title><p>This page isn't available.</p>", { status: 404, headers: siteHeaders() });
  }
  const query = new URL(request.url).searchParams;
  const ref = query.get(THANK_YOU_PARAM);
  // The proxy marks visits on the client's own domain (no second domain lookup here).
  const clientDomain = onClientDomain(request.headers, subAccountId);
  // Shown as the domain's 404 page (set by the proxy only): still a 404, kept out of search results.
  const notFound = request.headers.get(NOT_FOUND_PAGE_HEADER) === `${subAccountId}/${slug}`;
  if (!page.content.html) {
    // A paid VSL watch page: the buyer (thank-you reference after paying, 24 hours) or their own watch link (?v=) may play
    // it. Either is checked once: the browser gets the watch pass (a cookie for this host and page) and goes on to the
    // address without the token; later visits open from the pass (lib/vsl-pass.ts).
    const player = page.content.sections.find((s) => s.type === "vsl_watch");
    const host = requestHost(request.headers);
    if (player && !notFound) {
      const moved = await vslTokenRedirect({ search: query, host, pageId: page.id, subAccountId, slug, clientDomain });
      if (moved) return moved;
    }
    const kept = player ? vslCookies(request.headers.get("cookie")) : null;
    const thankYou = ref ?? kept?.thankYou ?? null;
    const vsl = player
      ? await openVslWatch((fn) => withService(getDatabase(), fn), page.id, { watch: query.get(VSL_WATCH_PARAM), thankYou: ref, pass: kept?.pass, host }).catch(() => null)
      : null;
    // Unlocked already (this visit or another device): the whole page, the buyer's links and the player's own button. Until
    // then the page has none of them (litePageDocument withholds them; /api/vsl/watch sends them once it unlocks).
    const opts = vsl ? { subAccountId, clientDomain, contactId: vsl.contactId, host } : null;
    const open = vsl?.unlocked && opts ? await Promise.all([unlockedContent(page.content, opts), unlockedPlayer(page.content, opts)]) : null;
    const shown = open ? { ...page, content: open[0] } : page;
    const doc = await litePageDocument({ subAccountId, page: shown, clientDomain, fields, thankYou, vsl: vsl ? vslClient(page.id, vsl, open?.[1] ?? null, { subAccountId, slug }) : null, appHost: isAppHost(host), noindex: notFound });
    const timing = `page;dur=${Math.round(pageMs)}, total;dur=${Math.round(performance.now() - started)};desc="rendered for this visit"`;
    return new Response(doc, {
      status: notFound ? 404 : 200,
      headers: { "content-type": "text/html; charset=utf-8", "x-content-type-options": "nosniff", "referrer-policy": "strict-origin-when-cross-origin", "cache-control": "no-store", "server-timing": timing, "x-asr-cache": "BYPASS" },
    });
  }
  const [tracking, paid] = await Promise.all([
    withAnon(getDatabase(), (tx) => publishedPageTracking(tx, page.id)).catch(() => null),
    ref ? thankYouPixelEvent((fn) => withService(getDatabase(), fn), ref, subAccountId).catch(() => null) : null,
  ]);
  const html = await siteHtmlDocument({ page, tracking, paid, clientDomain, notFound, fields });
  const timing = `page;dur=${Math.round(pageMs)}, tracking;dur=${Math.round(performance.now() - started - pageMs)}, total;dur=${Math.round(performance.now() - started)};desc="rendered for this visit"`;
  return new Response(html, { status: notFound ? 404 : 200, headers: siteHeaders({ "server-timing": timing, "x-asr-cache": "BYPASS" }, { clientDomain }) });
}
