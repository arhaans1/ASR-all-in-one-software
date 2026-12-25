import {
  BOOKING_PAGE_REVALIDATE,
  domainCacheTag,
  getPublishedPage,
  HOME_ROUTE_SLUG,
  isRouteHost,
  isRouteSlug,
  pageAbRunning,
  pageImageVariants,
  PUBLIC_PAGE_REVALIDATE,
  publishedPageTracking,
  resolveDomain,
  siteCacheTag,
  type PageImages,
  type PublishedPage,
  type PublishedTracking,
} from "@asr/core";
import { pageSlugRedirect } from "@asr/core/domains";
import { domainRedirect, domainSettings, isPortalPath } from "@asr/core/site-redirects";
import { getDatabase, withAnon } from "@asr/db";
import { fetchCdn } from "@/lib/cdn-internal";
import { isLightPage, litePageDocument } from "@/lib/page-lite-document";
import { abScript, movedDocument } from "@/lib/edge-docs";
import { isAppHost } from "@/lib/hosts";
import { isPagesHost } from "@/lib/pages-origin";
import { tagPublicRender } from "@/lib/public-cache";
import { siteHeaders } from "@/lib/site-html";
import { siteHtmlDocument } from "@/lib/site-page-html";

// A client domain's page, from the edge cache (docs/FUNNELS.md "Speed (edge cache)"). The CDN rewrites visits to / and
// /<slug> on clients' domains here without running the proxy (next.config.ts), so after the first visit nothing runs
// at all: no function, no database, however long the page sat idle. The copy is purged when anything it shows changes.
export const dynamic = "force-static";
export const revalidate = 3600;
export const dynamicParams = true;
export function generateStaticParams() {
  return [];
}

type Found =
  | { kind: "app" }
  | { kind: "portal"; subAccountId: string }
  | { kind: "page"; subAccountId: string; slug: string; page: PublishedPage; tracking: PublishedTracking | null; ab: boolean; images: PageImages }
  | { kind: "moved"; subAccountId: string; to: string; permanent: boolean }
  | { kind: "missing"; subAccountId: string; notFound: { slug: string; page: PublishedPage; tracking: PublishedTracking | null } | null };

/**
 * Everything the visit needs, in one database transaction (only when the copy is missing or purged): which client account
 * the domain belongs to, its live page at the address and, when nothing is live there, an old address's new one, the
 * domain's own redirect or its 404 page.
 */
async function find(host: string, asked: string): Promise<Found> {
  if (isAppHost(host) || isPagesHost(host)) return { kind: "app" }; // the app's own address: nothing to look up
  return withAnon(getDatabase(), async (tx): Promise<Found> => {
    const site = await resolveDomain(tx, host);
    if (!site) return { kind: "app" };
    if (site.purpose === "portal") {
      const path = asked === HOME_ROUTE_SLUG ? "/" : `/${asked}`;
      const redirect = isPortalPath(path) ? null : await domainRedirect(tx, host, path);
      if (redirect) return { kind: "moved", subAccountId: site.subAccountId, to: redirect.target, permanent: redirect.permanent };
      return { kind: "portal", subAccountId: site.subAccountId };
    }
    const slug = asked === HOME_ROUTE_SLUG ? site.homeSlug : asked;
    const page = slug ? await getPublishedPage(tx, site.subAccountId, slug) : null;
    if (page && slug) {
      const html = !!page.content.html;
      return { kind: "page", subAccountId: site.subAccountId, slug, page, tracking: html ? await publishedPageTracking(tx, page.id) : null, ab: await pageAbRunning(tx, page.id), images: await pageImageVariants(tx, page.id) };
    }
    if (asked !== HOME_ROUTE_SLUG && slug) {
      const to = await pageSlugRedirect(tx, site.subAccountId, slug);
      if (to) return { kind: "moved", subAccountId: site.subAccountId, to: `/${to}`, permanent: true };
      const redirect = await domainRedirect(tx, host, `/${slug}`);
      if (redirect) return { kind: "moved", subAccountId: site.subAccountId, to: redirect.target, permanent: redirect.permanent };
    }
    const nf = (await domainSettings(tx, host))?.notFound;
    const nfPage = nf ? await getPublishedPage(tx, site.subAccountId, nf) : null;
    return {
      kind: "missing",
      subAccountId: site.subAccountId,
      notFound: nf && nfPage ? { slug: nf, page: nfPage, tracking: nfPage.content.html ? await publishedPageTracking(tx, nfPage.id) : null } : null,
    };
  });
}

export async function GET(_request: Request, { params }: { params: Promise<{ host: string; slug: string }> }) {
  const started = performance.now();
  const p = await params;
  const host = decodeURIComponent(p.host).toLowerCase().split(":")[0]!;
  const asked = p.slug;
  const path = asked === HOME_ROUTE_SLUG ? "/" : `/${asked}`;
  const timing = (headers: Record<string, string>) => ({
    ...headers,
    // When and how fast this cached copy was made (the platform's x-vercel-cache says whether this visit was a hit).
    "server-timing": `render;dur=${Math.round(performance.now() - started)};desc="cached copy made ${new Date().toISOString()}"`,
  });
  if (!isRouteHost(host) || !isRouteSlug(asked)) return plain(404, "This page isn't available.", timing);
  // A database failure throws: nothing is cached, and the next visit tries again.
  const found = await find(host, asked);
  const tags = [domainCacheTag(host), ...("subAccountId" in found ? [siteCacheTag(found.subAccountId)] : [])];

  // Not a client's domain (an agency's own app address, say): signed-out visitors sign in, as the app does.
  if (found.kind === "app") {
    await tagPublicRender(tags, 300);
    return new Response(null, { status: 307, headers: timing({ location: path === "/" ? "/login" : `/login?next=${encodeURIComponent(path)}` }) });
  }

  // The account's member portal domain (docs/COURSES.md "Portal domain"): signed-in members carry the portal's cookie, so
  // their visits go through the proxy and never reach this copy; everyone else signs in first (an old
  // address with a saved redirect went on above).
  if (found.kind === "portal") {
    await tagPublicRender(tags, 300);
    return new Response(null, { status: 307, headers: timing({ location: "/login" }) });
  }

  // An old address or one of the domain's own redirects. The cached copy can't see the visit's query string, so the
  // browser goes on with it (UTMs and click ids survive); search engines follow the refresh.
  if (found.kind === "moved") {
    await tagPublicRender(tags, 300);
    return html(200, movedDocument(found.to, found.permanent), { ...timing({}), "x-robots-tag": "noindex" });
  }

  if (found.kind === "missing") {
    await tagPublicRender(tags, 300);
    const nf = found.notFound;
    if (!nf) return plain(404, "This page isn't available.", timing);
    if (nf.page.content.html) return html(404, await siteHtmlDocument({ page: nf.page, tracking: nf.tracking, clientDomain: true, notFound: true, fields: {} }), timing(siteDocHeaders()));
    const built = await builtPage(host, found.subAccountId, nf.slug, nf.page);
    return html(404, addToHead(built.body, '<meta name="robots" content="noindex">'), timing(built.headers));
  }

  const { page } = found;
  const booking = !page.content.html && page.content.sections.some((s) => s.type === "booking");
  await tagPublicRender(tags, booking ? BOOKING_PAGE_REVALIDATE : PUBLIC_PAGE_REVALIDATE);
  // A running split test: this copy is the original version, and a visitor's first view moves them onto the proxy, which
  // picks their version (and remembers it) on every view after (lib/edge-routes.ts AB_COOKIE).
  const ab = found.ab ? abScript(path) : "";
  if (page.content.html) {
    const doc = await siteHtmlDocument({ page, tracking: found.tracking, clientDomain: true, fields: {}, images: found.images });
    return html(200, ab ? addToHead(doc, ab) : doc, timing(siteDocHeaders()));
  }
  const built = await builtPage(host, found.subAccountId, found.slug, page, found.images);
  if (built.status !== 200) throw new Error(`cached page ${found.slug} answered ${built.status}`);
  return html(200, ab ? addToHead(built.body, ab) : built.body, timing(built.headers));
}

/**
 * A built (sections) page's HTML: light (rendered here with Preact, docs/FUNNELS.md "Speed"), or for a page with an
 * Order form section from its own cached copy (React, rendered once by /cdn/page).
 */
async function builtPage(host: string, subAccountId: string, slug: string, page: PublishedPage, images?: PageImages) {
  if (isLightPage(page.content)) {
    const body = await litePageDocument({ subAccountId, page, clientDomain: true, cached: true, images });
    return { status: 200, body, headers: LIGHT_HEADERS };
  }
  const res = await fetchCdn(`/cdn/page/${encodeURIComponent(host)}/${slug}`);
  const headers: Record<string, string> = { "content-type": res.headers.get("content-type") ?? "text/html; charset=utf-8" };
  const link = res.headers.get("link");
  if (link) headers.link = link;
  return { status: res.status, body: await res.text(), headers };
}

const LIGHT_HEADERS: Record<string, string> = { "content-type": "text/html; charset=utf-8", "x-content-type-options": "nosniff", "referrer-policy": "strict-origin-when-cross-origin" };

/** A website page's security headers (its own origin, with its tracking code), without "no-store": the edge keeps it. */
function siteDocHeaders(): Record<string, string> {
  const { "cache-control": _noStore, ...rest } = siteHeaders({}, { clientDomain: true }) as Record<string, string>;
  return rest;
}

const html = (status: number, body: string, headers: Record<string, string>) =>
  new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8", ...headers } });
const plain = (status: number, text: string, timing: (h: Record<string, string>) => Record<string, string>) =>
  html(status, `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Not found</title><p style="font-family:system-ui;margin:20vh auto;text-align:center">${text}</p>`, timing({}));

/** Right after <head> (or at the top). */
function addToHead(doc: string, tag: string) {
  const head = /<head(?:\s[^>]*)?>/i.exec(doc);
  return head ? doc.slice(0, head.index + head[0].length) + tag + doc.slice(head.index + head[0].length) : tag + doc;
}
