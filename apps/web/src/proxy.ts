import { pageSlugRedirect, publishedPageKind, resolveDomain } from "@asr/core/domains";
import { domainRedirect, domainSettings, NOT_FOUND_PAGE_HEADER, redirectLocation } from "@asr/core/site-redirects";
import { mfaRequired } from "@asr/core/two-factor";
import { getDatabase, withAnon, withUser, type UserClaims } from "@asr/db";
import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { isAppHost } from "@/lib/hosts";
import { supabaseEnv } from "@/lib/supabase/env";
import { pageVisit, TRACKED_PAGE, withVisitCookies } from "@/lib/tracker";

const PUBLIC_PATHS = ["/login", "/auth", "/api/health"];

/**
 * Exact paths that skip the session check: machine-to-machine endpoints that verify their own caller (a signature,
 * a secret or a verify token), and public pages. Never add a route here that relies on the signed-in person.
 */
const OPEN_PATHS = new Set([
  // Jobs (CRON_SECRET / the worker's secret).
  "/api/jobs/tick",
  "/api/ai/jobs/run",
  "/api/jobs/test-email",
  // Amazon SES (SNS-signed) and Supabase's send-email hook (signed).
  "/api/email/ses-events",
  "/api/email/inbound",
  // The email countdown timer's picture: public, made only from its link (no account data).
  "/api/email/countdown",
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
  "/forms.js",
  "/chat.js",
  "/privacy",
  "/terms",
  "/data-deletion",
  "/app.webmanifest",
  "/sw.js",
  "/offline.html",
]);

// Small per-instance cache so busy pages don't hit the database on every request.
const domainCache = new Map<string, { value: Awaited<ReturnType<typeof resolveDomain>>; expires: number }>();
async function lookupDomain(host: string) {
  const hit = domainCache.get(host);
  if (hit && hit.expires > Date.now()) return hit.value;
  const value = await withAnon(getDatabase(), (tx) => resolveDomain(tx, host)).catch(() => null);
  if (domainCache.size > 1000) domainCache.clear();
  domainCache.set(host, { value, expires: Date.now() + 60_000 });
  return value;
}

// Website pages (whole HTML documents) are served raw from /site/…; the rest render from sections.
// Cached briefly: a page that just went live may render once through /p, which frames it.
const kindCache = new Map<string, { value: "html" | "sections" | null; expires: number }>();
async function pageKind(subAccountId: string, slug: string) {
  const key = `${subAccountId}/${slug}`;
  const hit = kindCache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  const value = await withAnon(getDatabase(), (tx) => publishedPageKind(tx, subAccountId, slug)).catch(() => null);
  if (kindCache.size > 5000) kindCache.clear();
  kindCache.set(key, { value, expires: Date.now() + 30_000 });
  return value;
}
// Old web addresses of pages (renamed in the funnel editor or the page settings) answer with a 308
// to the page's current address. Looked up only when nothing is live at the address.
const movedCache = new Map<string, { value: string | null; expires: number }>();
async function movedTo(subAccountId: string, slug: string) {
  const key = `${subAccountId}/${slug}`;
  const hit = movedCache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  const value = await withAnon(getDatabase(), (tx) => pageSlugRedirect(tx, subAccountId, slug)).catch(() => null);
  if (movedCache.size > 5000) movedCache.clear();
  movedCache.set(key, { value, expires: Date.now() + 30_000 });
  return value;
}
// The domain's own redirects (Pages → Domains → Redirects), looked up only when no page is live at the address.
const redirectCache = new Map<string, { value: Awaited<ReturnType<typeof domainRedirect>>; expires: number }>();
async function domainRedirectFor(host: string, path: string) {
  const key = `${host}${path}`;
  const hit = redirectCache.get(key);
  if (hit && hit.expires > Date.now()) return hit.value;
  const value = await withAnon(getDatabase(), (tx) => domainRedirect(tx, host, path)).catch(() => null);
  if (redirectCache.size > 5000) redirectCache.clear();
  redirectCache.set(key, { value, expires: Date.now() + 30_000 });
  return value;
}
// The domain's 404 page and favicon (Domains → Redirects & SEO), looked up only for addresses with nothing on them.
const settingsCache = new Map<string, { value: Awaited<ReturnType<typeof domainSettings>>; expires: number }>();
async function domainSettingsFor(host: string) {
  const hit = settingsCache.get(host);
  if (hit && hit.expires > Date.now()) return hit.value;
  const value = await withAnon(getDatabase(), (tx) => domainSettings(tx, host)).catch(() => null);
  if (settingsCache.size > 1000) settingsCache.clear();
  settingsCache.set(host, { value, expires: Date.now() + 30_000 });
  return value;
}
/** A 308 to `pathname`, keeping the query string (UTMs, fbclid). */
function moved(request: NextRequest, pathname: string) {
  const url = request.nextUrl.clone();
  url.pathname = pathname;
  return NextResponse.redirect(url, 308);
}
// Two-step sign-in: people without a second factor are remembered briefly, so most requests don't ask
// the database. People with one are asked every time until their session is at aal2. Remembered per
// session, not per person: a new sign-in right after adding an authenticator must still ask for the code.
const noFactorCache = new Map<string, number>();
async function needsSecondStep(claims: UserClaims) {
  if (claims.aal === "aal2") return false;
  const key = `${claims.sub}:${claims.session_id ?? ""}`;
  const until = noFactorCache.get(key);
  if (until && until > Date.now()) return false;
  const required = await withUser(getDatabase(), claims, (tx) => mfaRequired(tx)).catch((error) => {
    // A database hiccup shouldn't lock everyone out; pages still need the database to show anything.
    console.error("two-step check failed", (error as Error).message);
    return false;
  });
  if (!required) {
    if (noFactorCache.size > 10_000) noFactorCache.clear();
    noFactorCache.set(key, Date.now() + 30_000);
  }
  return required;
}

const PAGE_PATH = /^\/p\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/([a-z0-9-]{1,64})$/;

/** Refreshes the Supabase session cookie on every request and sends signed-out users to /login. */
export async function proxy(request: NextRequest) {
  // A client's own domain: "/" shows its home page, "/<slug>" its other published pages.
  const host = (request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "").split(":")[0]!.toLowerCase();
  const isPublicApi = /^\/(api\/forms|api\/hooks|api\/track|api\/book|api\/pay|api\/payments\/webhook|api\/webinars|api\/vsl|api\/chat|chat|f|u|w|l|book|pay|learn|invoice|credit-note|billing-details|doc|certificate|rate)\//.test(request.nextUrl.pathname) || request.nextUrl.pathname === "/api/geo" || request.nextUrl.pathname === "/forms.js" || request.nextUrl.pathname === "/chat.js";
  if (!isAppHost(host) && !isPublicApi) {
    const site = await lookupDomain(host);
    if (site) {
      const path = request.nextUrl.pathname.replace(/\/+$/, "") || "/";
      const slug = path === "/" ? site.homeSlug : path.slice(1);
      // Search engines' files for the domain (docs/FUNNELS.md "Sitemap, robots.txt and redirects").
      if (path === "/robots.txt" || path === "/sitemap.xml" || path === "/site-icon") {
        const files = request.nextUrl.clone();
        files.pathname = `/site-files${path === "/site-icon" ? "/icon" : path}`;
        files.search = "";
        return NextResponse.rewrite(files);
      }
      const url = request.nextUrl.clone();
      const valid = !!slug && /^[a-z0-9-]{1,64}$/.test(slug);
      url.pathname = valid ? `/p/${site.subAccountId}/${slug}` : "/p/none/none";
      const kind = valid ? await pageKind(site.subAccountId, slug!) : null;
      if (kind === "html") url.pathname = `/site/${site.subAccountId}/${slug}`;
      if (valid && kind === null && path !== "/") {
        const to = await movedTo(site.subAccountId, slug!);
        if (to) return moved(request, `/${to}`);
      }
      if (kind === null && path !== "/" && path.length <= 600) {
        const redirect = await domainRedirectFor(host, path);
        if (redirect) return NextResponse.redirect(redirectLocation(redirect.target, request.nextUrl.origin, request.nextUrl.search), redirect.permanent ? 301 : 302);
      }
      const visit = pageVisit(request, host);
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
    const kind = await pageKind(pagePath[1]!, pagePath[2]!);
    if (kind === "html") {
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
  // Visitor pages: the native tracker's first-party cookies (docs/FORMS.md "Tracking").
  if (TRACKED_PAGE.test(p)) {
    const visit = pageVisit(request, host);
    return withVisitCookies(NextResponse.next({ request: { headers: visit.headers } }), visit);
  }
  if (/^\/(p|site|f|u|w|l|book|pay|learn|invoice|credit-note|billing-details|doc|certificate|review|reviews|rate|chat|api\/chat|api\/hooks|api\/webinars|api\/vsl|api\/forms|api\/track|api\/book|api\/pay|api\/payments\/webhook)\//.test(p) || p.startsWith("/api/mcp") || p.startsWith("/api/oauth/") || p.startsWith("/.well-known/") || p.startsWith("/api/billing/webhook/") || p.startsWith("/api/billing/razorpay/callback/") || p.startsWith("/api/channels/") || OPEN_PATHS.has(p) || p.startsWith("/api/learn-oauth/") || p.startsWith("/api/unsubscribe/")) return NextResponse.next();
  // Signed preview links (docs/FUNNELS.md "Preview links"): no sign-in; the page checks the link itself.
  if (/^\/preview\/[0-9a-f-]{36}\/[0-9a-f-]{36}(\/html)?$/i.test(p) && request.nextUrl.searchParams.has("pt")) return NextResponse.next();
  let response = NextResponse.next({ request });
  const { url, key } = supabaseEnv();

  const supabase = createServerClient(url, key, {
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet) {
        for (const { name, value } of cookiesToSet) request.cookies.set(name, value);
        response = NextResponse.next({ request });
        for (const { name, value, options } of cookiesToSet) response.cookies.set(name, value, options);
      },
    },
  });

  // Must run right after creating the client: it validates and refreshes the session.
  const { data } = await supabase.auth.getClaims();
  const signedIn = Boolean(data?.claims?.sub);
  const path = request.nextUrl.pathname;

  if (!signedIn && !PUBLIC_PATHS.some((p) => path === p || path.startsWith(`${p}/`))) {
    const loginUrl = request.nextUrl.clone();
    loginUrl.pathname = "/login";
    // Keep the query string (e.g. an AI app's /oauth/authorize request) so sign-in returns to it.
    loginUrl.search = path === "/" ? "" : `?next=${encodeURIComponent(path + request.nextUrl.search)}`;
    return NextResponse.redirect(loginUrl);
  }

  // Two-step sign-in: a password-level session of someone with an authenticator app confirms a code
  // first (docs/ARCHITECTURE.md "Two-step sign-in"). /auth pages (the code page, sign-out) stay open.
  if (signedIn && !path.startsWith("/auth/") && path !== "/login" && (await needsSecondStep(data!.claims as UserClaims))) {
    if (path.startsWith("/api/")) return NextResponse.json({ error: "Confirm your sign-in code first." }, { status: 401 });
    const mfaUrl = request.nextUrl.clone();
    mfaUrl.pathname = "/auth/mfa";
    mfaUrl.search = path === "/" ? "" : `?next=${encodeURIComponent(path + request.nextUrl.search)}`;
    const redirect = NextResponse.redirect(mfaUrl);
    // Keep a session the check above just refreshed.
    for (const c of response.cookies.getAll()) redirect.cookies.set(c);
    return redirect;
  }

  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)"],
};
