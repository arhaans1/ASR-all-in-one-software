import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

// The proxy's lookups, without a database: which pages are live, where old addresses moved, custom domains.
const SUB = "11111111-2222-4333-8444-555555555555";
const live = new Map<string, "html" | "sections">();
const movedFrom = new Map<string, string>();
const lookups = { kind: 0, moved: 0 };
vi.mock("@asr/db", () => ({ getDatabase: () => ({}), withAnon: (_db: unknown, fn: (tx: unknown) => unknown) => fn({}) }));
vi.mock("@asr/core/domains", () => ({
  resolveDomain: async (_tx: unknown, host: string) =>
    host === "client.example.com" ? { subAccountId: SUB, homeSlug: "home", purpose: "site" } : host === "learn.example.com" ? { subAccountId: SUB, homeSlug: null, purpose: "portal" } : null,
  publishedPageKind: async (_tx: unknown, sub: string, slug: string) => (lookups.kind++, live.get(`${sub}/${slug}`) ?? null),
  pageSlugRedirect: async (_tx: unknown, sub: string, slug: string) => (lookups.moved++, movedFrom.get(`${sub}/${slug}`) ?? null),
  // Built pages are light unless the test marks one as having an Order form section.
  publishedPageLight: async (_tx: unknown, sub: string, slug: string) => live.get(`${sub}/${slug}`) === "sections" && !withCheckout.has(`${sub}/${slug}`),
}));
const withCheckout = new Set<string>();
vi.mock("@/lib/supabase/env", () => ({ supabaseEnv: () => ({ url: "https://x.supabase.co", key: "k" }) }));

const { proxy } = await import("../src/proxy");
const get = (url: string, host = new URL(url).host) => proxy(new NextRequest(url, { headers: { host } }));

describe("proxy: old page addresses (funnel editor)", () => {
  beforeEach(() => {
    live.clear();
    movedFrom.clear();
    live.set(`${SUB}/welcome`, "sections");
    live.set(`${SUB}/home`, "sections");
    movedFrom.set(`${SUB}/thank-you`, "welcome");
  });

  it("308s an old /p address to the new one, keeping the query string", async () => {
    const res = await get(`https://crm.example.test/p/${SUB}/thank-you?utm_source=fb&fbclid=AbC`);
    expect(res.status).toBe(308);
    expect(res.headers.get("location")).toBe(`https://crm.example.test/p/${SUB}/welcome?utm_source=fb&fbclid=AbC`);
  });

  it("308s an old address on a client's own domain to the new path there", async () => {
    const res = await get("https://client.example.com/thank-you?x=1");
    expect(res.status).toBe(308);
    expect(res.headers.get("location")).toBe("https://client.example.com/welcome?x=1");
  });

  it("serves live pages as before, and doesn't look up redirects for them", async () => {
    const before = lookups.moved;
    const res = await get(`https://crm.example.test/p/${SUB}/welcome`);
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
    const home = await get("https://client.example.com/");
    expect(home.headers.get("x-middleware-rewrite")).toContain(`/p/${SUB}/home`);
    expect(lookups.moved).toBe(before);
  });

  it("unknown addresses fall through to the page (404) instead of redirecting", async () => {
    const res = await get(`https://crm.example.test/p/${SUB}/nothing-here`);
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
    const domain = await get("https://client.example.com/nothing-here");
    expect(domain.headers.get("x-middleware-rewrite")).toContain(`/p/${SUB}/nothing-here`);
  });

  it("scanners' file addresses on a client's domain get a plain 404 without the page function; page-like ones still reach the page", async () => {
    for (const path of ["/.env", "/.git/HEAD", "/wp-login.php", "/assets/js/auth.js", "/css/site.css", "/config.json", "/backup.sql"]) {
      const res = await get(`https://client.example.com${path}`);
      expect(res.status, path).toBe(404);
      expect(res.headers.get("x-middleware-rewrite"), path).toBeNull();
    }
    // The domain's own files and page-like addresses are untouched (the domain's 404 page answers those).
    expect((await get("https://client.example.com/robots.txt")).headers.get("x-middleware-rewrite")).toContain("/site-files/robots.txt");
    expect((await get("https://client.example.com/sitemap.xml")).headers.get("x-middleware-rewrite")).toContain("/site-files/sitemap.xml");
    expect((await get("https://client.example.com/about.html")).headers.get("x-middleware-rewrite")).toContain("/p/none/none");
    // The app's own addresses are not client domains: left alone.
    expect((await get("https://crm.example.test/forms.js")).status).not.toBe(404);
  });

  it("a plain visit to a built page's app address comes from the edge cache: light (/cdn/p) or Order form pages (/cdn/p-page)", async () => {
    live.set(`${SUB}/light-offer`, "sections");
    const ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
    const res = await proxy(new NextRequest(`https://crm.example.test/p/${SUB}/light-offer?utm_source=fb&fbclid=AbC`, { headers: { host: "crm.example.test", "user-agent": ua } }));
    // The query is read by the page itself (every visitor shares one copy); the visit's tracking rides in _asr_pv.
    const to = new URL(res.headers.get("x-middleware-rewrite")!);
    expect(to.pathname + to.search).toBe(`/cdn/p/${SUB}/light-offer`);
    const pv = JSON.parse(Buffer.from(decodeURIComponent(res.cookies.get("_asr_pv")!.value), "base64url").toString()) as Record<string, string>;
    expect(pv).toMatchObject({ utm_source: "fb", fbclid: "AbC" });
    live.set(`${SUB}/order-offer`, "sections");
    withCheckout.add(`${SUB}/order-offer`);
    expect((await get(`https://crm.example.test/p/${SUB}/order-offer`)).headers.get("x-middleware-rewrite")).toContain(`/cdn/p-page/${SUB}/order-offer`);
    // PAGE_LITE=off: the Next.js app's copy.
    process.env.PAGE_LITE = "off";
    live.set(`${SUB}/light-two`, "sections");
    expect((await get(`https://crm.example.test/p/${SUB}/light-two`)).headers.get("x-middleware-rewrite")).toContain(`/cdn/p-page/${SUB}/light-two`);
    delete process.env.PAGE_LITE;
  });

  it("per visit: watch links, thank-you pages and split-test visitors (/site), app navigations and server actions (/p)", async () => {
    live.set(`${SUB}/light-offer`, "sections");
    const res = await get(`https://crm.example.test/p/${SUB}/light-offer?v=abc`);
    expect(res.headers.get("x-middleware-rewrite")).toContain(`/site/${SUB}/light-offer?v=abc`);
    expect((await get(`https://crm.example.test/p/${SUB}/light-offer?asr_ty=ref`)).headers.get("x-middleware-rewrite")).toContain(`/site/${SUB}/light-offer?asr_ty=ref`);
    const ab = await proxy(new NextRequest(`https://crm.example.test/p/${SUB}/light-offer`, { headers: { host: "crm.example.test", cookie: "_asr_ab=1" } }));
    expect(ab.headers.get("x-middleware-rewrite")).toContain(`/site/${SUB}/light-offer`);
    const nav = await proxy(new NextRequest(`https://crm.example.test/p/${SUB}/light-offer`, { headers: { host: "crm.example.test", rsc: "1" } }));
    expect(nav.headers.get("x-middleware-rewrite")).toBeNull();
    const action = await proxy(new NextRequest(`https://crm.example.test/p/${SUB}/light-offer`, { method: "POST", headers: { host: "crm.example.test", "next-action": "x" } }));
    expect(action.headers.get("x-middleware-rewrite")).toBeNull();
    live.set(`${SUB}/order-offer`, "sections");
    withCheckout.add(`${SUB}/order-offer`);
    expect((await get(`https://crm.example.test/p/${SUB}/order-offer?asr_ty=ref`)).headers.get("x-middleware-rewrite")).toBeNull();
  });

  it("a watch pass or after-payment cookie skips the edge cache (/site), and an app address on the client's domain moves to /<slug>", async () => {
    live.set(`${SUB}/watch`, "sections");
    const pass = await proxy(new NextRequest(`https://crm.example.test/p/${SUB}/watch`, { headers: { host: "crm.example.test", cookie: "asr_vw=x" } }));
    expect(pass.headers.get("x-middleware-rewrite")).toContain(`/site/${SUB}/watch`);
    const ref = await proxy(new NextRequest(`https://crm.example.test/p/${SUB}/watch`, { headers: { host: "crm.example.test", cookie: "asr_vty=x" } }));
    expect(ref.headers.get("x-middleware-rewrite")).toContain(`/site/${SUB}/watch`);
    const domain = await proxy(new NextRequest("https://client.example.com/watch", { headers: { host: "client.example.com", cookie: "asr_vw=x" } }));
    // On a client's domain the CDN rule already skipped the cache (test/edge-routes.test.ts): the page itself serves it.
    expect(domain.headers.get("x-middleware-rewrite")).toContain(`/p/${SUB}/watch`);
    expect(domain.headers.get("x-middleware-rewrite")).not.toContain("/cdn/");
    // The watch page's old "Book your call" link (/p/<account>/<slug>) on the client's own domain: its page there.
    const moved = await get(`https://client.example.com/p/${SUB}/book-call?asr_c=tok`);
    expect(moved.status).toBe(308);
    expect(moved.headers.get("location")).toBe("https://client.example.com/book-call?asr_c=tok");
    // Another account's /p address isn't moved.
    expect((await get("https://client.example.com/p/99999999-2222-4333-8444-555555555555/x")).status).not.toBe(308);
  });

  it("website (HTML) pages are still served raw from /site", async () => {
    live.set(`${SUB}/about`, "html");
    const res = await get(`https://crm.example.test/p/${SUB}/about`);
    expect(res.headers.get("x-middleware-rewrite")).toContain(`/site/${SUB}/about`);
  });

  it("the custom-event relay (/api/track/event) isn't rewritten to a page on a client's domain (T7)", async () => {
    const res = await get("https://client.example.com/api/track/event");
    expect(res.headers.get("x-middleware-rewrite") ?? "").not.toContain("/p/");
  });

  it("the forms script and custom-form endpoints are served on a client's domain, not rewritten to a page (8b)", async () => {
    for (const path of ["/forms.js", "/api/forms/6f1d2b8e-5a4c-4d3e-9f2a-1b2c3d4e5f60/headless"]) {
      const res = await get(`https://client.example.com${path}`);
      expect(res.headers.get("x-middleware-rewrite") ?? "").not.toContain("/p/");
      expect(res.headers.get("location")).toBeNull();
    }
  });
});

describe("proxy: native tracker cookies (T4)", () => {
  const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
  const visit = (url: string, headers: Record<string, string> = {}) =>
    proxy(new NextRequest(url, { headers: { host: new URL(url).host, "user-agent": CHROME, ...headers } }));
  /** name -> full Set-Cookie line */
  const setCookies = (res: Response) =>
    Object.fromEntries(res.headers.getSetCookie().map((c) => [c.slice(0, c.indexOf("=")), c]));
  const value = (line: string) => decodeURIComponent(line.slice(line.indexOf("=") + 1, line.indexOf(";")));
  const forwarded = (res: Response) => res.headers.get("x-middleware-request-x-asr-trk");

  beforeEach(() => {
    live.clear();
    live.set(`${SUB}/welcome`, "sections");
    live.set(`${SUB}/home`, "sections");
  });

  it("a page visit from an ad sets _fbc, _fbp and the visit cookies, and passes the fields to the page; the URL is untouched", async () => {
    const res = await visit(`https://crm.example.test/p/${SUB}/welcome?utm_source=fb&utm_campaign=x&fbclid=AbC`);
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
    const c = setCookies(res);
    // The visit state is kept per client account on the shared address (docs/FORMS.md "Tracking").
    const stateCookie = `_asr_t_${SUB.replace(/-/g, "")}`;
    // _asr_pv: the visit's tracking for the edge-cached copy of the page (its tracker reads it), not HttpOnly.
    expect(Object.keys(c).sort()).toEqual(["_asr_pv", "_asr_sid", "_asr_vid", "_fbc", "_fbp", stateCookie].sort());
    expect(c._asr_pv).not.toMatch(/HttpOnly/i);
    expect(value(c._fbc!)).toMatch(/^fb\.1\.\d{13}\.AbC$/);
    expect(value(c._fbp!)).toMatch(/^fb\.1\.\d{13}\.\d{10}$/);
    for (const line of Object.values(c)) expect(line).toMatch(/Path=\/;.*Secure;.*SameSite=lax/i);
    expect(c._fbc).not.toMatch(/HttpOnly/i); // Meta's own pixel reads these
    expect(c._fbp).not.toMatch(/HttpOnly/i);
    expect(c[stateCookie]).toMatch(/HttpOnly/i);
    expect(c._asr_vid).toMatch(/HttpOnly/i);
    const fields = JSON.parse(Buffer.from(forwarded(res)!, "base64url").toString()) as Record<string, string>;
    expect(fields).toMatchObject({ utm_source: "fb", utm_campaign: "x", fbclid: "AbC", first_utm_source: "fb", fbc: value(c._fbc!) });
  });

  it("_fbc changes only with a new fbclid; an existing _fbp is reused", async () => {
    const fbc = "fb.1.1764000000000.AbC";
    const fbp = "fb.1.1764000000000.1234567890";
    const same = setCookies(await visit(`https://crm.example.test/p/${SUB}/welcome?fbclid=AbC`, { cookie: `_fbc=${fbc}; _fbp=${fbp}` }));
    expect(same._fbc).toBeUndefined();
    expect(same._fbp).toBeUndefined();
    const other = setCookies(await visit(`https://crm.example.test/p/${SUB}/welcome?fbclid=NewOne`, { cookie: `_fbc=${fbc}; _fbp=${fbp}` }));
    expect(value(other._fbc!)).toMatch(/^fb\.1\.\d{13}\.NewOne$/);
    expect(other._fbp).toBeUndefined();
  });

  it("no cookies for prefetches or bots, and a visitor can't send their own tracking header", async () => {
    const url = `https://crm.example.test/p/${SUB}/welcome?utm_source=fb&fbclid=AbC`;
    for (const h of [{ purpose: "prefetch" }, { "next-router-prefetch": "1" }, { "sec-purpose": "prefetch;prerender" }, { "user-agent": "facebookexternalhit/1.1" }, { "user-agent": "Googlebot/2.1" }]) {
      const res = await visit(url, h);
      expect(res.headers.getSetCookie()).toEqual([]);
      expect(forwarded(res) ?? "").toBe("");
    }
    const spoof = Buffer.from(JSON.stringify({ utm_source: "spoofed" })).toString("base64url");
    const res = await visit(`https://crm.example.test/p/${SUB}/welcome`, { "x-asr-trk": spoof, purpose: "prefetch" });
    expect(forwarded(res) ?? "").toBe("");
    const real = await visit(`https://crm.example.test/p/${SUB}/welcome?utm_source=fb`, { "x-asr-trk": spoof });
    expect(Buffer.from(forwarded(real)!, "base64url").toString()).not.toContain("spoofed");
  });

  it("a client's own domain gets the cookies too", async () => {
    const res = await visit("https://client.example.com/?utm_source=ig&fbclid=Dom1");
    expect(res.headers.get("x-middleware-rewrite")).toContain(`/p/${SUB}/home`);
    const c = setCookies(res);
    expect(value(c._fbc!)).toMatch(/\.Dom1$/);
    expect(c._asr_vid).toBeDefined();
  });

  it("app pages (not public pages) are left alone", async () => {
    const res = await visit("https://crm.example.test/login?fbclid=AbC");
    expect(res.headers.getSetCookie().filter((l) => /^_(fbc|fbp|asr_)/.test(l))).toEqual([]);
  });
});

describe("proxy: an account's portal domain (docs/COURSES.md \"Portal domain\")", () => {
  const OTHER = "99999999-2222-4333-8444-555555555555";
  const told = (res: Response) => res.headers.get("x-middleware-request-x-asr-portal");

  it("serves the portal at the domain's root and tells its pages so", async () => {
    for (const [path, to] of [
      ["/", `/learn/${SUB}`],
      ["/login", `/learn/${SUB}`],
      ["/calendar", `/learn/${SUB}/calendar`],
      [`/c/${OTHER}?l=abc`, `/learn/${SUB}/c/${OTHER}`],
      [`/community/${OTHER}/p/${OTHER}`, `/learn/${SUB}/community/${OTHER}/p/${OTHER}`],
    ] as const) {
      const res = await get(`https://learn.example.com${path}`);
      expect(res.headers.get("x-middleware-rewrite"), path).toContain(to);
      expect(told(res), path).toBe(SUB);
    }
    expect((await get("https://learn.example.com/c/x?l=abc")).headers.get("x-middleware-rewrite")).toContain("?l=abc");
  });

  it("the portal's own /learn address on its domain is told too (sign-in links come back there), and only for that account", async () => {
    expect(told(await get(`https://learn.example.com/learn/${SUB}/access/token`))).toBe(SUB);
    expect(told(await get(`https://learn.example.com/learn/${OTHER}`))).toBeNull();
  });

  it("a visitor can't claim to be on a portal domain", async () => {
    for (const url of [`https://crm.example.test/learn/${SUB}`, `https://client.example.com/learn/${SUB}`]) {
      const res = await proxy(new NextRequest(url, { headers: { host: new URL(url).host, "x-asr-portal": SUB } }));
      expect(told(res), url).toBeNull();
    }
  });

  it("leaves the app's API alone there, and pages domains as before", async () => {
    expect((await get("https://learn.example.com/api/mcp")).headers.get("x-middleware-rewrite")).toBeNull();
    expect(told(await get("https://client.example.com/"))).toBeNull();
  });
});

describe("proxy: the portal's address name, /learn/<slug> (docs/COURSES.md \"Portal address\")", () => {
  const PLAIN = "99999999-2222-4333-8444-555555555555";
  const routes: Record<string, { subAccountId: string | null; slug: string | null }> = {
    "yoga-club": { subAccountId: SUB, slug: "yoga-club" },
    [SUB]: { subAccountId: SUB, slug: "yoga-club" },
    [PLAIN]: { subAccountId: PLAIN, slug: null },
  };
  const named = (res: Response) => res.headers.get("x-middleware-request-x-asr-portal-slug");
  const page = (url: string, headers: Record<string, string> = {}) =>
    proxy(new NextRequest(url, { headers: { host: new URL(url).host, accept: "text/html,application/xhtml+xml", ...headers } }));

  beforeAll(() => {
    process.env.APP_URL = "https://crm.example.test";
    vi.stubGlobal("fetch", async (url: string) => {
      const key = String(url).split("/api/portal-route/")[1] ?? "";
      const route = routes[key] ?? { subAccountId: null, slug: null };
      return new Response(JSON.stringify(route), { status: route.subAccountId ? 200 : 404, headers: { "content-type": "application/json" } });
    });
  });
  afterAll(() => {
    vi.unstubAllGlobals();
    delete process.env.APP_URL;
  });

  it("shows the account's portal at its name, and tells its pages the name", async () => {
    for (const [path, to] of [
      ["/learn/yoga-club", `/learn/${SUB}`],
      ["/learn/yoga-club/c/abc?l=1", `/learn/${SUB}/c/abc?l=1`],
      ["/learn/yoga-club/access/token", `/learn/${SUB}/access/token`],
    ] as const) {
      const res = await page(`https://crm.example.test${path}`);
      expect(res.headers.get("x-middleware-rewrite"), path).toContain(to);
      expect(named(res), path).toBe(`${SUB} yoga-club`);
    }
  });

  it("leaves an unknown name to the app, and a visitor can't claim a name", async () => {
    const res = await page("https://crm.example.test/learn/nobody-here");
    expect(res.headers.get("x-middleware-rewrite")).toBeNull();
    expect(named(res)).toBeNull();
    expect(named(await page(`https://crm.example.test/learn/${PLAIN}`, { "x-asr-portal-slug": `${PLAIN} fake` }))).toBeNull();
  });

  it("sends old /learn/<account> page visits to the name, with the visitor's portal session", async () => {
    const res = await page(`https://crm.example.test/learn/${SUB}/c/abc?l=1`, { cookie: "asr_learn=session-token; asr_learn_preview=preview-token" });
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("https://crm.example.test/learn/yoga-club/c/abc?l=1");
    const cookies = res.headers.getSetCookie().join("\n");
    expect(cookies).toContain("asr_learn=session-token; Path=/learn/yoga-club");
    expect(cookies).toContain("asr_learn_preview=preview-token; Path=/learn/yoga-club");
    expect(cookies).toMatch(/HttpOnly/i);
  });

  it("keeps old addresses as they are for app navigations, server actions, feeds, accounts without a name and the portal domain", async () => {
    for (const headers of [{ rsc: "1" }, { "next-action": "abc" }, { accept: "text/calendar" }]) {
      expect((await page(`https://crm.example.test/learn/${SUB}/calendar`, headers)).status, JSON.stringify(headers)).toBe(200);
    }
    expect((await page(`https://crm.example.test/learn/${PLAIN}`)).status).toBe(200);
    const onDomain = await page(`https://learn.example.com/learn/${SUB}/access/token`);
    expect(onDomain.status).toBe(200);
    expect(onDomain.headers.get("x-middleware-request-x-asr-portal")).toBe(SUB);
  });
});

describe("proxy: links from messages on a client's own domain (docs/FUNNELS.md)", () => {
  const T = "6f1d2b8e-5a4c-4d3e-9f2a-1b2c3d4e5f60";
  // Every kind of link the CRM sends to a client's audience.
  const PATHS = [
    `/u/${T}.sig`, `/api/unsubscribe/${T}.sig`, "/api/email/logo?p=branding%2Fa%2Flogo.png&v=1", "/api/email/countdown?to=1", `/l/${T}.sig`,
    `/book/${T}`, `/book/manage/${T}.sig`, `/book/menu/${T}`, `/api/book/${T}`, `/pay/${T}`, "/pay/return?order=1", `/pay/retry/${T}.sig`, `/pay/order/${T}`, `/pay/offer/${T}`,
    `/invoice/${T}.sig`, `/credit-note/${T}.sig`, `/doc/${T}.sig`, `/billing-details/${T}.sig`, `/rate/${T}`, `/rate/${T}/go`, `/reviews/${SUB}`, `/certificate/ABCD-1234`,
    `/f/${T}`, `/f/ab12cd34`, `/files/${T.replaceAll("-", "")}`, `/w/${T}`, `/w/join/${T}`, `/w/room/${T}.sig`,
  ];
  it.each(["client.example.com", "learn.example.com", "crm.example.test"])("are served on %s as they are", async (host) => {
    for (const path of PATHS)
      for (const method of ["GET", "POST"]) {
        const res = await proxy(new NextRequest(`https://${host}${path}`, { method, headers: { host } }));
        expect(res.status, `${method} ${path}`).toBe(200);
        // Never sent to another address (the app's, or its sign-in page), and never taken for one of the site's pages.
        expect(res.headers.get("location"), `${method} ${path}`).toBeNull();
        expect(res.headers.get("x-middleware-rewrite") ?? "", `${method} ${path}`).not.toMatch(/\/(?:p|site|learn)\//);
      }
  });

  it("Library files' public links go to the file route, and nothing else under /files does", async () => {
    const token = T.replaceAll("-", "");
    for (const host of ["client.example.com", "learn.example.com", "crm.example.test"]) {
      const visit = (path: string) => proxy(new NextRequest(`https://${host}${path}`, { headers: { host } }));
      expect((await visit(`/files/${token}?x=1`)).headers.get("x-middleware-rewrite")).toMatch(new RegExp(`/api/file-links/${token}$`));
      for (const path of [`/files/${token.toUpperCase()}`, `/files/${token}/x`, "/files/ab12cd34"]) expect((await visit(path)).headers.get("x-middleware-rewrite") ?? "", path).not.toContain("file-links");
    }
    // The app's and portal domains' own robots.txt, without signing in.
    for (const host of ["learn.example.com", "crm.example.test"]) {
      const res = await proxy(new NextRequest(`https://${host}/robots.txt`, { headers: { host } }));
      expect([res.status, res.headers.get("location"), res.headers.get("x-middleware-rewrite")]).toEqual([200, null, null]);
    }
  });

  it("the app's private screens and API aren't opened up by it", async () => {
    for (const path of ["/api/email/other", "/api/unsubscribe", "/reviews"]) {
      const res = await get(`https://client.example.com${path}`);
      expect(res.headers.get("x-middleware-rewrite") ?? res.headers.get("location"), path).toBeTruthy();
    }
  });
});

describe("proxy: opening an account", () => {
  it("sends /s/<account> to its Dashboard without checking the session, keeping the query", async () => {
    const res = await get(`https://crm.example.test/s/${SUB}?x=1`);
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(`https://crm.example.test/s/${SUB}/dashboard?x=1`);
  });

  it("leaves the account's other addresses, and actions posted to it, alone", async () => {
    const dashboard = await get(`https://crm.example.test/s/${SUB}/dashboard`);
    expect(dashboard.headers.get("location")).toBe(`https://crm.example.test/login?next=${encodeURIComponent(`/s/${SUB}/dashboard`)}`);
    const post = await proxy(new NextRequest(`https://crm.example.test/s/${SUB}`, { method: "POST", headers: { host: "crm.example.test" } }));
    expect(post.headers.get("location")).not.toContain("/dashboard");
  });
});
