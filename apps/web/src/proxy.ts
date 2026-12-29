import { pageSlugRedirect, publishedPageKind, publishedPageLight, resolveDomain } from "@asr/core/domains";
import { cachedFormMode, hasPersonalParams, HOME_ROUTE_SLUG, parsePageRoute, parsePortalRoute, parseSiteRoute, PORTAL_SLUG, type PageRoute, type PortalRoute, type SiteRoute } from "@asr/core/public-cache";
import { PAGE_VISIT_COOKIE, PAGE_VISIT_MAX_AGE, TRACKING_HEADER } from "@asr/core/tracking";
import { domainRedirect, domainSettings, isPortalPath, NOT_FOUND_PAGE_HEADER, redirectLocation } from "@asr/core/site-redirects";
import { getDatabase, withAnon } from "@asr/db";
import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { isCdnRequest, markClientDomain } from "@/lib/cdn-internal";
import { AB_COOKIE, LEARN_COOKIE, LEARN_PREVIEW_BACK_COOKIE, LEARN_PREVIEW_COOKIE, PORTAL_HEADER, PORTAL_ID_HEADER, PORTAL_SLUG_HEADER } from "@/lib/edge-routes";
import { accountHome } from "@/lib/account-home";
import { isBotProbe } from "@/lib/bot-probe";
import { isAppHost, REQUEST_PATH_HEADER } from "@/lib/hosts";
import { pagesHostEmbed, pagesHostResponse } from "@/lib/pages-host";
import { isPagesHost } from "@/lib/pages-origin";
import { supabaseEnv } from "@/lib/supabase/env";
import { getClaimsFast } from "@/lib/supabase/jwks";
import { pageVisit, TRACKED_PAGE, withVisitCookies, type PageVisit } from "@/lib/tracker";
import { withDeadline } from "@/lib/with-deadline";
import { authErrorKind } from "./lib/auth-error";

const PUBLIC_PATHS = ["/login", "/auth", "/api/health"];

/**
 * Exact paths that skip the session check: machine-to-machine endpoints that verify their own caller (a signature,
 * a secret or a verify token), and public pages. Never add a route here that relies on the signed-in person.
 */
const OPEN_PATHS = new Set([
  // Jobs (CRON_SECRET / the worker's secret).
  "/api/jobs/tick",
  "/api/jobs/warm",
  "/api/ai/jobs/run",
  "/api/comm-calls/recordings/run",
  "/api/meetings/run",
  // The meeting notetaker's server (MEETING_BOT_SECRET).
  "/api/meeting-bot/sync",
  "/api/meeting-bot/upload",
  "/api/meeting-bot/finish",
  "/api/meeting-bot/failed",
  "/api/jobs/test-email",
  // Amazon SES (SNS-signed) and Supabase's send-email hook (signed).
  "/api/email/ses-events",
  "/api/email/inbound",
  // The email countdown timer's picture: public, made only from its link (no account data).
  "/api/email/countdown",
  // Email logo badges (a stored logo on white, for dark mode): public, read only from public Storage.
  "/api/email/logo",
  // The installed app's icons and favicon drawn from an agency's logo: public, read only from public Storage.
  "/api/app-icon",
  "/api/auth/send-email",
  // Replies to support emails, received by Resend (Standard Webhooks signature).
  "/api/support/inbound",
  // Meta: the social planner's webhook (verify token + X-Hub-Signature-256), and the data deletion and
  // deauthorize callbacks (Meta's signed_request). /api/social/meta/start and /callback need the session.
  "/api/social/meta/webhook",
  "/api/social/meta/data-deletion",
  "/api/social/meta/deauthorize",
  // Public files and pages.
  "/api/geo",
  "/robots.txt",
  "/forms.js",
  "/booking.js",
  "/chat.js",
  "/privacy",
  "/terms",
  "/data-deletion",
  "/app.webmanifest",
  "/sw.js",
  "/offline.html",
]);

// The proxy runs at the edge near each visitor, far from the database (Singapore): a database lookup here costs a round
// trip across the region per query, and a fresh connection on every cold start. Clients' domains are routed from an
// edge-cached answer instead (docs/FUNNELS.md "Speed"); the database lookups below are the fallback for addresses with
// nothing live on them (404 pages, old addresses, redirects) or when that answer can't be had.
const routeCache = new Map<string, { value: SiteRoute; expires: number }>();
async function siteRoute(host: string, slugKey: string): Promise<SiteRoute | null> {
  const key = `${host}/${slugKey}`;
  const hit = routeCache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  const origin = (process.env.APP_URL ?? "").replace(/\/+$/, "");
  if (!/^https?:\/\//.test(origin)) return null;
  const value = await fetch(`${origin}/api/site-route/${encodeURIComponent(host)}/${slugKey}`, { signal: AbortSignal.timeout(2500), headers: { accept: "application/json" } })
    .then(async (res) => (res.ok || res.status === 404 ? parseSiteRoute(await res.json()) : null))
    .catch(() => null);
  if (!value) return null; // not remembered: the next visit asks again
  if (routeCache.size > 5000) routeCache.clear();
  routeCache.set(key, { value, expires: Date.now() + 30_000 });
  return value;
}
// Which account and portal a /learn/<slug or id> address belongs to (docs/COURSES.md "Portal address",
// docs/MULTI-PORTAL.md), from an edge-cached answer.
const portalRouteCache = new Map<string, { value: PortalRoute; expires: number }>();
async function portalRouteFor(key: string): Promise<PortalRoute | null> {
  const hit = portalRouteCache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  const origin = (process.env.APP_URL ?? "").replace(/\/+$/, "");
  if (!/^https?:\/\//.test(origin)) return null;
  const value = await fetch(`${origin}/api/portal-route/${key}`, { signal: AbortSignal.timeout(2500), headers: { accept: "application/json" } })
    .then(async (res) => (res.ok || res.status === 404 ? parsePortalRoute(await res.json()) : null))
    .catch(() => null);
  if (!value) return null; // not remembered: the next visit asks again
  if (portalRouteCache.size > 5000) portalRouteCache.clear();
  portalRouteCache.set(key, { value, expires: Date.now() + 30_000 });
  return value;
}

/** A page visit in the browser (not a React navigation, server action, prefetch or a calendar app's feed request). */
const pageNavigation = (request: NextRequest) =>
  (request.method === "GET" || request.method === "HEAD") &&
  !request.headers.has("rsc") &&
  !request.headers.has("next-action") &&
  !request.headers.has("next-router-prefetch") &&
  (request.headers.get("accept") ?? "").includes("text/html");

/**
 * An old /learn/<portal>/… page visit for a portal that has an address name now: sent on to /learn/<slug>/…, with the
 * visitor's portal session (and a team member's preview) carried to the new address, so nobody is signed out by it.
 * Temporary (307): the address name can change again.
 */
function toPortalSlug(request: NextRequest, slug: string, rest: string) {
  const url = request.nextUrl.clone();
  url.pathname = `/learn/${slug}${rest}`;
  const res = NextResponse.redirect(url, 307);
  const keep = { httpOnly: true, secure: url.protocol === "https:", sameSite: "lax" as const, path: `/learn/${slug}` };
  const session = request.cookies.get(LEARN_COOKIE)?.value;
  if (session) res.cookies.set(LEARN_COOKIE, session, { ...keep, maxAge: 30 * 24 * 3600 });
  for (const name of [LEARN_PREVIEW_COOKIE, LEARN_PREVIEW_BACK_COOKIE]) {
    const value = request.cookies.get(name)?.value;
    if (value) res.cookies.set(name, value, { ...keep, maxAge: 2 * 3600 });
  }
  return res;
}

/** A rewrite to a page from the edge cache: the visit's tracking goes in a short-lived cookie the page's tracker reads. */
function cachedRewrite(request: NextRequest, pathname: string, visit: PageVisit) {
  const url = request.nextUrl.clone();
  url.pathname = pathname;
  url.search = ""; // utm_*, fbclid…: read by the page itself, so every visitor shares one cached copy
  const res = withVisitCookies(NextResponse.rewrite(url, { request: { headers: visit.headers } }), visit);
  const fields = visit.cookies.length || visit.headers.has(TRACKING_HEADER) ? visit.headers.get(TRACKING_HEADER) : null;
  if (fields && fields.length < 3800) res.cookies.set(PAGE_VISIT_COOKIE, fields, { path: "/", secure: true, sameSite: "lax", maxAge: PAGE_VISIT_MAX_AGE, httpOnly: false });
  return res;
}

/** A visitor doesn't wait longer than this for one lookup (a full pooler keeps a query waiting 15 seconds and more). */
const LOOKUP_MS = 5000;

/**
 * A per-instance memo of a database lookup, for `ms`, so busy pages don't hit the database on every request. A lookup that
 * fails (the database busy or unreachable) answers `fallback` and isn't remembered: the next visit asks again, instead of
 * every visit on this instance getting the fallback (a 404, say) for the memo's whole lifetime.
 */
async function remembered<T>(cache: Map<string, { value: T; expires: number }>, key: string, ms: number, max: number, fallback: T | (() => never), lookup: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  let value: T;
  try {
    value = await withDeadline(lookup(), LOOKUP_MS);
  } catch {
    return typeof fallback === "function" ? (fallback as () => never)() : fallback;
  }
  if (cache.size > max) cache.clear();
  cache.set(key, { value, expires: Date.now() + ms });
  return value;
}

type Site = Awaited<ReturnType<typeof resolveDomain>>;
class DomainUnknown extends Error {}
const domainCache = new Map<string, { value: Site; expires: number }>();
/**
 * The account a host belongs to. From its home page's edge-cached answer (siteRoute: every address with nothing live on
 * it, scanners' guesses included, used to cost a database lookup here), else from the database. Throws DomainUnknown
 * when neither could say.
 */
const lookupDomain = (host: string) =>
  remembered<Site>(domainCache, host, 60_000, 1000, () => { throw new DomainUnknown(); }, async () => {
    const home = await siteRoute(host, HOME_ROUTE_SLUG);
    if (home) return home.subAccountId ? { subAccountId: home.subAccountId, homeSlug: home.slug, purpose: home.portal ? "portal" : "site", portalId: home.portal ? (home.portalId ?? home.subAccountId) : null } : null;
    return withAnon(getDatabase(), (tx) => resolveDomain(tx, host));
  });

/** A page visit on a host nobody could place for now: the browser tries again by itself, search engines come back later. */
const busyPage = () =>
  new NextResponse('<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="5"><title>One moment</title><p style="font-family:system-ui;margin:20vh auto;text-align:center">This page is taking longer than usual. Trying again in a few seconds.</p>', {
    status: 503,
    headers: { "content-type": "text/html; charset=utf-8", "retry-after": "5", "cache-control": "no-store" },
  });

// Website pages (whole HTML documents) are served raw from /site/…; the rest render from sections.
// Cached briefly: a page that just went live may render once through /p, which frames it.
const kindCache = new Map<string, { value: "html" | "sections" | null; expires: number }>();
const pageKind = (subAccountId: string, slug: string) =>
  remembered(kindCache, `${subAccountId}/${slug}`, 30_000, 5000, null, () => withAnon(getDatabase(), (tx) => publishedPageKind(tx, subAccountId, slug)));

// What lives at a page's /p/<account>/<slug> address (its kind, and whether it renders light: lib/page-lite-document.ts).
// From an edge-cached answer (/api/page-route), as for clients' domains: a burst of visitors starts many fresh proxy
// instances, and when each asked the database itself they used up its connections (the pooler's limit is 200 clients).
// The database is the fallback when that answer can't be had.
const pageRouteCache = new Map<string, { value: PageRoute; expires: number }>();
const lightCache = new Map<string, { value: boolean; expires: number }>();
async function pageRoute(subAccountId: string, slug: string): Promise<PageRoute> {
  const key = `${subAccountId}/${slug}`;
  const hit = pageRouteCache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  const origin = (process.env.APP_URL ?? "").replace(/\/+$/, "");
  const value = /^https?:\/\//.test(origin)
    ? await fetch(`${origin}/api/page-route/${subAccountId}/${slug}`, { signal: AbortSignal.timeout(2500), headers: { accept: "application/json" } })
        .then(async (res) => (res.ok || res.status === 404 ? parsePageRoute(await res.json()) : null))
        .catch(() => null)
    : null;
  if (value) {
    if (pageRouteCache.size > 5000) pageRouteCache.clear();
    pageRouteCache.set(key, { value, expires: Date.now() + 30_000 });
    return value;
  }
  const kind = await pageKind(subAccountId, slug);
  const light = kind === "sections" && (await remembered(lightCache, key, 30_000, 5000, false, () => withAnon(getDatabase(), (tx) => publishedPageLight(tx, subAccountId, slug))));
  return { kind, light };
}

// Old web addresses of pages (renamed in the funnel editor or the page settings) answer with a 308
// to the page's current address. Looked up only when nothing is live at the address.
const movedCache = new Map<string, { value: string | null; expires: number }>();
const movedTo = (subAccountId: string, slug: string) =>
  remembered(movedCache, `${subAccountId}/${slug}`, 30_000, 5000, null, () => withAnon(getDatabase(), (tx) => pageSlugRedirect(tx, subAccountId, slug)));

// The domain's own redirects (Pages → Domains → Redirects), looked up only when no page is live at the address.
const redirectCache = new Map<string, { value: Awaited<ReturnType<typeof domainRedirect>>; expires: number }>();
const domainRedirectFor = (host: string, path: string) =>
  remembered(redirectCache, `${host}${path}`, 30_000, 5000, null, () => withAnon(getDatabase(), (tx) => domainRedirect(tx, host, path)));

// The domain's 404 page and favicon (Domains → Redirects & SEO), looked up only for addresses with nothing on them.
const settingsCache = new Map<string, { value: Awaited<ReturnType<typeof domainSettings>>; expires: number }>();
const domainSettingsFor = (host: string) => remembered(settingsCache, host, 30_000, 1000, null, () => withAnon(getDatabase(), (tx) => domainSettings(tx, host)));

/** The answer for an address the domain redirects (301 / 302, the visitor's query string kept), or null. */
async function savedRedirect(request: NextRequest, host: string, path: string) {
  if (path === "/" || path.length > 600) return null;
  const redirect = await domainRedirectFor(host, path);
  return redirect ? NextResponse.redirect(redirectLocation(redirect.target, request.nextUrl.origin, request.nextUrl.search), redirect.permanent ? 301 : 302) : null;
}

/** A 308 to `pathname`, keeping the query string (UTMs, fbclid). */
function moved(request: NextRequest, pathname: string) {
  const url = request.nextUrl.clone();
  url.pathname = pathname;
  return NextResponse.redirect(url, 308);
}

/**
 * Files a page domain never serves, asked for by scanners (/.env, /wp-login.php, /assets/js/app.js): a plain 404 from
 * here, without starting the page function. Page-like addresses (/old-page, /about.html) still get the domain's 404 page.
 */
const NOT_A_PAGE = /(^|\/)\.[^/]|\.(?:js|mjs|css|map|php\d?|aspx?|jsp|cgi|env|ini|cfg|conf|config|ya?ml|json|xml|txt|sql|bak|old|log|zip|gz|tar|rar|7z|sh|py|rb|pl)$/i;

/**
 * A visit to a portal's own domain (docs/COURSES.md "Portal domain"): the member portal at the domain's root, "/" and
 * "/login" its home (the sign-in page when signed out), "/<path>" the portal's /learn/<account>/<path>. The pages are
 * told which of the account's portals it is (PORTAL_ID_HEADER, docs/MULTI-PORTAL.md) and that they're on its domain
 * (PORTAL_HEADER), so their links stay on clean paths. The app's own API and build files are left to the app (null).
 * An address that isn't one of the portal's own (an old community's link) follows the domain's saved redirect, if any.
 */
async function portalAnswer(request: NextRequest, host: string, subAccountId: string, portalId: string) {
  const p = request.nextUrl.pathname;
  if (p.startsWith("/api/") || p.startsWith("/_next/") || p === "/robots.txt") return null;
  const url = request.nextUrl.clone();
  const rest = p.replace(/\/+$/, "");
  const redirect = isPortalPath(p) ? null : await savedRedirect(request, host, rest);
  if (redirect) return redirect;
  url.pathname = rest === "" || rest === "/login" ? `/learn/${subAccountId}` : `/learn/${subAccountId}${rest}`;
  const headers = portalHeaders(request);
  headers.set(PORTAL_HEADER, portalId);
  headers.set(PORTAL_ID_HEADER, portalId);
  return NextResponse.rewrite(url, { request: { headers } });
}

/** The visit's headers without the portal headers the browser may have sent: only the proxy sets those. */
function portalHeaders(request: NextRequest) {
  const headers = new Headers(request.headers);
  headers.delete(PORTAL_HEADER);
  headers.delete(PORTAL_SLUG_HEADER);
  headers.delete(PORTAL_ID_HEADER);
  return headers;
}

/** A Library document's public link: /files/<token>, the same on every address. */
const PUBLIC_FILE_PATH = /^\/files\/([0-9a-f]{32})$/;

const LEARN_PATH = /^\/learn\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\/|$)/;

const LEARN_SLUG_PATH = /^\/learn\/([a-z0-9-]{3,32})(\/.*)?$/;

const PAGE_PATH = /^\/p\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/([a-z0-9-]{1,64})$/;

/** A client account's own address, /s/<account>, with nothing after it. */
const ACCOUNT_PATH = /^\/s\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/i;

/** Refreshes the Supabase session cookie on every request and sends signed-out users to /login. */
export async function proxy(request: NextRequest) {
  // The isolated pages host: public pages and what they embed only, never the app or a client's domain.
  const host = (request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "").split(":")[0]!.toLowerCase();
  // Scanners: answered before the session, the database or a redirect to /login (which they followed, each time a render).
  if (isBotProbe(request.nextUrl.pathname, isAppHost(host))) return new NextResponse("Not found", { status: 404, headers: { "cache-control": "public, max-age=86400" } });
  if (isPagesHost(host)) return pagesHostResponse(request, host) ?? pagesHostEmbed(request, await answer(request));
  return answer(request);
}

async function answer(request: NextRequest) {
  // Edge-cached copies are only reached through the rewrites below (for a host the page was found on), never directly.
  // (/cdn/site reads a built page's copy from /cdn/page with the server's own key.)
  if (request.nextUrl.pathname.startsWith("/cdn/")) return isCdnRequest(request.headers) ? NextResponse.next() : new NextResponse("Not found", { status: 404 });
  // A client's own domain: "/" shows its home page, "/<slug>" its other published pages.
  const host = (request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "").split(":")[0]!.toLowerCase();
  const isPublicApi = /^\/(api\/site-route|api\/page-route|api\/portal-route|api\/forms|api\/hooks|api\/track|api\/book|api\/pay|api\/payments\/webhook|api\/webinars|api\/vsl|api\/chat|chat|f|u|w|l|book|pay|learn|invoice|credit-note|billing-details|doc|certificate|rate|reviews|api\/unsubscribe)\//.test(request.nextUrl.pathname) || PUBLIC_FILE_PATH.test(request.nextUrl.pathname) || request.nextUrl.pathname === "/api/email/logo" || request.nextUrl.pathname === "/api/email/countdown" || request.nextUrl.pathname === "/api/geo" || request.nextUrl.pathname === "/api/thumb" || request.nextUrl.pathname === "/api/font" || request.nextUrl.pathname === "/api/font/css" || request.nextUrl.pathname === "/forms.js" || request.nextUrl.pathname === "/booking.js" || request.nextUrl.pathname === "/chat.js";
  if (!isPagesHost(host) && !isAppHost(host) && !isPublicApi) {
    const path = request.nextUrl.pathname.replace(/\/+$/, "") || "/";
    const slugKey = path === "/" ? HOME_ROUTE_SLUG : path.slice(1);
    let notClientDomain = false;
    if (slugKey === HOME_ROUTE_SLUG || /^[a-z0-9-]{1,64}$/.test(slugKey)) {
      const route = await siteRoute(host, slugKey);
      // Not a client's domain (an agency's own app address, say): the app answers, as below.
      if (route && !route.subAccountId) notClientDomain = true;
      if (route?.portal && route.subAccountId) {
        const portal = await portalAnswer(request, host, route.subAccountId, route.portalId ?? route.subAccountId);
        if (portal) return portal;
      }
      if (route?.subAccountId && route.kind && route.slug) {
        const visit = pageVisit(request, host);
        const read = request.method === "GET" || request.method === "HEAD";
        if (read && !route.dynamic && !hasPersonalParams(request.nextUrl.searchParams, request.cookies)) {
          // A light section page is rendered by the cached site route itself (lib/page-lite-document.ts).
          const res = cachedRewrite(request, route.kind === "html" ? `/cdn/html/${host}/${route.slug}` : route.light ? `/cdn/site/${host}/${route.slug}` : `/cdn/page/${host}/${route.slug}`, visit);
          // The page's split test ended: its visitors go back to the edge-cached copy without the proxy.
          if (request.cookies.has(AB_COOKIE)) res.cookies.set(AB_COOKIE, "", { path, maxAge: 0 });
          return res;
        }
        // Rendered for this visitor: a split test, a thank-you page after paying, a paid video's watch link.
        const url = request.nextUrl.clone();
        url.pathname = route.kind === "html" || route.light ? `/site/${route.subAccountId}/${route.slug}` : `/p/${route.subAccountId}/${route.slug}`;
        markClientDomain(visit.headers, route.subAccountId);
        return withVisitCookies(NextResponse.rewrite(url, { request: { headers: visit.headers } }), visit);
      }
    }
    let site: Site = null;
    try {
      if (!notClientDomain) site = await lookupDomain(host);
    } catch {
      // Not known whose this is. The app's own addresses (signing in on an agency's domain) go on; a page visit gets a
      // short "try again" instead of the app's sign-in page on a client's website.
      if (!/^\/(?:login|auth|api|_next)(?:\/|$)/.test(path)) return busyPage();
    }
    const portal = site?.purpose === "portal" ? await portalAnswer(request, host, site.subAccountId, site.portalId ?? site.subAccountId) : null;
    if (portal) return portal;
    if (site && site.purpose !== "portal") {
      // One of the account's pages at its app address (/p/<account>/<slug>, e.g. a button saved with that link): the
      // same page at its address on this domain.
      const appPage = PAGE_PATH.exec(path);
      if (appPage && appPage[1] === site.subAccountId) return moved(request, `/${appPage[2]}`);
      const slug = path === "/" ? site.homeSlug : path.slice(1);
      // Search engines' files for the domain (docs/FUNNELS.md "Sitemap, robots.txt and redirects").
      if (path === "/robots.txt" || path === "/sitemap.xml" || path === "/site-icon") {
        const files = request.nextUrl.clone();
        files.pathname = `/site-files${path === "/site-icon" ? "/icon" : path}`;
        files.search = "";
        return NextResponse.rewrite(files);
      }
      if (NOT_A_PAGE.test(path)) return new NextResponse("Not found", { status: 404, headers: { "cache-control": "public, max-age=3600" } });
      const url = request.nextUrl.clone();
      const valid = !!slug && /^[a-z0-9-]{1,64}$/.test(slug);
      url.pathname = valid ? `/p/${site.subAccountId}/${slug}` : "/p/none/none";
      const kind = valid ? await pageKind(site.subAccountId, slug!) : null;
      if (kind === "html") url.pathname = `/site/${site.subAccountId}/${slug}`;
      if (valid && kind === null && path !== "/") {
        const to = await movedTo(site.subAccountId, slug!);
        if (to) return moved(request, `/${to}`);
      }
      const redirect = kind === null ? await savedRedirect(request, host, path) : null;
      if (redirect) return redirect;
      const visit = pageVisit(request, host);
      markClientDomain(visit.headers, site.subAccountId);
      // Nothing here: the domain's own 404 page, if it has one (the page still answers 404).
      if (kind === null) {
        const notFound = (await domainSettingsFor(host))?.notFound;
        if (notFound) {
          visit.headers.set(NOT_FOUND_PAGE_HEADER, `${site.subAccountId}/${notFound}`);
          // A website (HTML) page is served raw from /site, which answers 404 for it here.
          if ((await pageKind(site.subAccountId, notFound)) === "html") url.pathname = `/site/${site.subAccountId}/${notFound}`;
        }
      }
      return withVisitCookies(NextResponse.rewrite(url, { request: { headers: visit.headers } }), visit);
    }
  }
  // Published pages, forms and booking pages are public; the MCP endpoint authenticates with its own access
  // keys or OAuth tokens, and the OAuth endpoints and discovery documents are public by design. Guest review
  // links (/review/<token>) check their own token and password in the database. Automations' inbound webhooks
  // (/api/hooks/workflows/<key>) are found by their secret key.
  const p = request.nextUrl.pathname;
  const pagePath = PAGE_PATH.exec(p);
  if (pagePath) {
    const plainLoad = (request.method === "GET" || request.method === "HEAD") && !request.headers.has("rsc") && !request.headers.has("next-action");
    const { kind, light: lightPage } = await pageRoute(pagePath[1]!, pagePath[2]!);
    if (kind === "html") {
      const url = request.nextUrl.clone();
      url.pathname = `/site/${pagePath[1]}/${pagePath[2]}`;
      const visit = pageVisit(request, host);
      return withVisitCookies(NextResponse.rewrite(url, { request: { headers: visit.headers } }), visit);
    }
    // A light section page (plain page loads only: the app's own navigations and server actions stay with /p).
    const light = kind === "sections" && plainLoad && process.env.PAGE_LITE !== "off" && lightPage;
    // The edge-cached copy for a plain visit (docs/FUNNELS.md "Speed"), as on clients' domains: accounts without their own
    // domain share these addresses. Per visit: split-test visitors, thank-you pages and watch links (and website pages,
    // whose sandbox can't read the visit's cookie).
    if (kind === "sections" && plainLoad && !request.cookies.has(AB_COOKIE) && !hasPersonalParams(request.nextUrl.searchParams, request.cookies)) {
      return cachedRewrite(request, `${light ? "/cdn/p" : "/cdn/p-page"}/${pagePath[1]}/${pagePath[2]}`, pageVisit(request, host));
    }
    if (light) {
      const url = request.nextUrl.clone();
      url.pathname = `/site/${pagePath[1]}/${pagePath[2]}`;
      const visit = pageVisit(request, host);
      return withVisitCookies(NextResponse.rewrite(url, { request: { headers: visit.headers } }), visit);
    }
    if (kind === null) {
      const to = await movedTo(pagePath[1]!, pagePath[2]!);
      if (to) return moved(request, `/p/${pagePath[1]}/${to}`);
    }
  }
  // A member portal's own address (/learn/<portal>/…), on any host. The pages live at /learn/<account>/…: an account's
  // first portal has the account's id, its other portals (docs/MULTI-PORTAL.md) are sent there. Either way the pages
  // are told which portal it is (PORTAL_ID_HEADER), and on the portal's own domain (sign-in links and Google sign-in come
  // back here) that they're on it, as for the domain's clean paths; never from the browser.
  const learnPath = LEARN_PATH.exec(p);
  if (learnPath) {
    const key = learnPath[1]!;
    const rest = p.slice(`/learn/${key}`.length);
    const headers = portalHeaders(request);
    const toAccount = (subAccountId: string) => {
      if (subAccountId === key) return NextResponse.next({ request: { headers } });
      const url = request.nextUrl.clone();
      url.pathname = `/learn/${subAccountId}${rest}`;
      return NextResponse.rewrite(url, { request: { headers } });
    };
    if (!isAppHost(host)) {
      const site = await lookupDomain(host).catch(() => null);
      if (site?.purpose === "portal" && (site.portalId ?? site.subAccountId) === key) {
        headers.set(PORTAL_HEADER, key);
        headers.set(PORTAL_ID_HEADER, key);
        return toAccount(site.subAccountId);
      }
    }
    const route = await portalRouteFor(key);
    headers.set(PORTAL_ID_HEADER, key);
    if (route?.subAccountId && route.portalId === key) {
      // A portal with an address name (docs/COURSES.md "Portal address"): page visits go to /learn/<slug>/….
      if (route.slug && pageNavigation(request)) return toPortalSlug(request, route.slug, rest);
      return toAccount(route.subAccountId);
    }
    // Not known (or the answer couldn't be had): the account's own address, as before portals.
    return NextResponse.next({ request: { headers } });
  }
  // A portal at its address name, /learn/<slug>/…: the account's own /learn/<account>/… pages, told the portal and the
  // name so their links keep it. An unknown name is left to the app (its "not found").
  const learnSlug = LEARN_SLUG_PATH.exec(p);
  if (learnSlug && PORTAL_SLUG.test(learnSlug[1]!)) {
    const headers = portalHeaders(request);
    const route = await portalRouteFor(learnSlug[1]!);
    if (route?.subAccountId && route.slug === learnSlug[1]) {
      const portalId = route.portalId ?? route.subAccountId;
      const url = request.nextUrl.clone();
      url.pathname = `/learn/${route.subAccountId}${learnSlug[2] ?? ""}`;
      headers.set(PORTAL_SLUG_HEADER, `${portalId} ${route.slug}`);
      headers.set(PORTAL_ID_HEADER, portalId);
      return NextResponse.rewrite(url, { request: { headers } });
    }
    return NextResponse.next({ request: { headers } });
  }
  // A Library document's public link (docs/ONBOARDING-REVAMP.md §4 "Public links"), or a short link /f/<code> (8
  // characters, so never a form's id).
  const fileCode = PUBLIC_FILE_PATH.exec(p) ?? /^\/f\/([0-9a-z]{8})$/.exec(p);
  if (fileCode) {
    const url = request.nextUrl.clone();
    url.pathname = `/api/file-links/${fileCode[1]}`;
    url.search = "";
    return NextResponse.rewrite(url);
  }
  // Pop-ups and embeds from forms.js (the visitor's tracking after #): the form comes from the edge cache.
  const formPath = /^\/f\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/.exec(p);
  const formMode = formPath && (request.method === "GET" || request.method === "HEAD") ? cachedFormMode(request.nextUrl.searchParams) : null;
  if (formPath && formMode) return cachedRewrite(request, `/cdn/form/${formPath[1]}/${formMode}/${request.nextUrl.searchParams.get("asr_style") || "-"}`, pageVisit(request, host));
  // Visitor pages: the native tracker's first-party cookies (docs/FORMS.md "Tracking").
  if (TRACKED_PAGE.test(p)) {
    const visit = pageVisit(request, host);
    return withVisitCookies(NextResponse.next({ request: { headers: visit.headers } }), visit);
  }
  if (/^\/(p|site|f|u|w|l|book|pay|learn|invoice|credit-note|billing-details|doc|certificate|review|reviews|rate|chat|api\/site-route|api\/page-route|api\/portal-route|api\/chat|api\/hooks|api\/webinars|api\/vsl|api\/forms|api\/track|api\/book|api\/pay|api\/payments\/webhook)\//.test(p) || p.startsWith("/api/mcp") || p === "/api/thumb" || p === "/api/font" || p === "/api/font/css" || p.startsWith("/api/oauth/") || p.startsWith("/.well-known/") || p.startsWith("/api/billing/webhook/") || p.startsWith("/api/billing/razorpay/callback/") || p.startsWith("/api/channels/") || OPEN_PATHS.has(p) || p.startsWith("/api/learn-oauth/") || p.startsWith("/api/unsubscribe/")) return NextResponse.next();
  // Signed preview links (docs/FUNNELS.md "Preview links"): no sign-in; the page checks the link itself.
  if (/^\/preview\/[0-9a-f-]{36}\/[0-9a-f-]{36}(\/html)?$/i.test(p) && request.nextUrl.searchParams.has("pt")) return NextResponse.next();
  // Opening an account: its Dashboard, before the session check, the layout and the access check, which the Dashboard does
  // itself (signed out → /login, no access → 404, locked → Onboarding). Doing them here too meant doing them twice.
  const account = ACCOUNT_PATH.exec(p);
  if (account && (request.method === "GET" || request.method === "HEAD")) {
    const url = request.nextUrl.clone();
    url.pathname = accountHome(account[1]!);
    return NextResponse.redirect(url, 307);
  }
  // Where the visit was going, for pages that send people on (the sign-in code page keeps it as `next`). Always set here,
  // so a value sent by the browser never gets through.
  const onward = () => {
    const headers = new Headers(request.headers);
    headers.set(REQUEST_PATH_HEADER, (request.nextUrl.pathname + request.nextUrl.search).slice(0, 2000));
    return NextResponse.next({ request: { headers } });
  };
  let response = onward();
  const { url, key } = supabaseEnv();

  const supabase = createServerClient(url, key, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
        response = onward();
        for (const { name, value, options } of cookiesToSet) response.cookies.set(name, value, options);
      },
    },
  });

  // Must run right after creating the client: it validates and refreshes the session.
  const { data } = await getClaimsFast(supabase.auth);
  const signedIn = Boolean(data?.claims?.sub);
  const path = request.nextUrl.pathname;

  if (!signedIn && !PUBLIC_PATHS.some((p) => path === p || path.startsWith(`${p}/`))) {
    const loginUrl = request.nextUrl.clone();
    loginUrl.pathname = "/login";
    // Keep the query string (e.g. an AI app's /oauth/authorize request) so sign-in returns to it.
    // A failed sign-in that came back here (e.g. "OAuth state has expired") gets a clear message on /login.
    const failed = authErrorKind(request.nextUrl.searchParams);
    loginUrl.search = failed ? `?error=${failed}` : path === "/" ? "" : `?next=${encodeURIComponent(path + request.nextUrl.search)}`;
    return NextResponse.redirect(loginUrl);
  }

  // Two-step sign-in (a code from an authenticator app) is checked by the pages and actions themselves, next to the
  // database (requireRealUser in lib/session.ts): checked here, at the edge, it cost a database round trip from the
  // visitor's region on most clicks.
  return response;
}

// The proxy skips a client domain's page visits (/ and /<page address>): the CDN rewrites those to the edge-cached
// /cdn/site/<host>/<slug> itself (next.config.ts), so a cached page runs no function at all. It still runs for every
// other path, for the app's own top-level paths (next.config.ts RESERVED_PATHS) and for page visits that need it: a
// running split test, a thank-you page after paying, a watch link, React navigations and server actions, signed-in
// people. Literal values only (Next reads them at build time); test/edge-routes.test.ts keeps them in step with the
// rewrites, so every visit is handled by exactly one of the two.
export const config = {
  matcher: [
    "/((?!_next/static|_next/image|_asr/|_img/|_font/|api/track/|api/thumb$|api/font$)(?!.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$)[^/]+/.*)",
    "/((?!.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$)(?:account|admin|agency|api|auth|billing-details|book|cdn|certificate|chat|credit-note|data-deletion|doc|f|fe|invite|invoice|l|learn|login|oauth|p|pay|preview|privacy|prospect|rate|review|reviews|s|site|site-files|site-icon|support|templates|terms|u|w|workspaces|[^/]*[^a-z0-9/-][^/]*|[a-z0-9-]{65,}))",
    { source: "/((?:[a-z0-9-]{1,64})?)", has: [{ type: "cookie", key: "_asr_ab" }] },
    { source: "/((?:[a-z0-9-]{1,64})?)", has: [{ type: "cookie", key: "asr_learn" }] },
    { source: "/((?:[a-z0-9-]{1,64})?)", has: [{ type: "query", key: "asr_ty" }] },
    { source: "/((?:[a-z0-9-]{1,64})?)", has: [{ type: "query", key: "v" }] },
    { source: "/((?:[a-z0-9-]{1,64})?)", has: [{ type: "cookie", key: "asr_vw" }] },
    { source: "/((?:[a-z0-9-]{1,64})?)", has: [{ type: "cookie", key: "asr_vty" }] },
    { source: "/((?:[a-z0-9-]{1,64})?)", has: [{ type: "header", key: "rsc" }] },
    { source: "/((?:[a-z0-9-]{1,64})?)", has: [{ type: "header", key: "next-router-prefetch" }] },
    { source: "/((?:[a-z0-9-]{1,64})?)", has: [{ type: "header", key: "next-action" }] },
    { source: "/((?:[a-z0-9-]{1,64})?)", has: [{ type: "header", key: "cookie", value: ".*sb-[^=;]*-auth-token.*" }] },
  ],
};
