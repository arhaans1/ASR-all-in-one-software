import { randomBytes } from "node:crypto";
import { runInNewContext } from "node:vm";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Custom pages with the isolated pages host on (docs/FUNNELS.md "The pages host"), without a database: the shell at the
// app's address, the page on the pages host, form replies there, previews, and everything as before without the setting.
const SUB = "11111111-2222-4333-8444-555555555555";
const PAGE = "22222222-2222-4333-8444-555555555555";
const VISITOR = "33333333-2222-4333-8444-555555555555";
const HTML = `<!doctype html><html><head><title>Watch &amp; learn</title><meta name="description" content='Say "hi"'><meta property="og:image" content="https://files.example/a.png">
<meta http-equiv="refresh" content="0;url=https://evil.example"><link rel="canonical" href="https://client.example.com/offer"><link rel="stylesheet" href="https://evil.example/x.css"><script>window.pageScript=1</script>
<!-- <meta name="author" content="commented"> --></head><body><h1>Hi</h1><iframe src="https://vimeo.com/76979871"></iframe></body></html>`;
const seenVisitors: (string | undefined)[] = [];
let submitted: Record<string, unknown>[] = [];
vi.mock("server-only", () => ({}));
vi.mock("@asr/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asr/db")>()),
  getDatabase: () => ({}),
  withAnon: (_db: unknown, fn: (tx: unknown) => unknown) => fn({}),
  withService: (_db: unknown, fn: (tx: unknown) => unknown) => fn({}),
}));
vi.mock("@asr/core/domains", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asr/core/domains")>()),
  pageSlugRedirect: async () => null,
  resolveDomain: async (_tx: unknown, host: string) => (host === "client.example.com" ? { subAccountId: SUB, homeSlug: "home" } : null),
}));
vi.mock("@asr/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asr/core")>()),
  resolveAppDomain: async (_tx: unknown, host: string) => (host === "app.agency.test" ? { agencyId: "a" } : null),
  getPublishedPageForVisitor: async (_tx: unknown, _sub: string, slug: string, visitor?: string) => {
    seenVisitors.push(visitor);
    if (slug === "built") return { id: PAGE, title: "Built", content: { sections: [] }, abVariant: null };
    if (slug === "bad-head") return { id: PAGE, title: "x</title><script>alert(1)</script>", content: { html: '<head><meta name="description" content="a\'><script>alert(2)</script>"></head><body></body>' }, abVariant: null };
    return slug === "offer" ? { id: PAGE, title: "Offer", content: { html: HTML }, abVariant: null } : null;
  },
  publishedPageTracking: async () => null,
  pageImageVariants: async () => ({}),
  previewPage: async () => ({ id: PAGE, content: { html: HTML } }),
  knownVisitorForPage: async () => null,
  submitSiteForm: async (_tx: unknown, _id: string, fields: Record<string, unknown>) => (submitted.push(fields), { ok: true }),
}));
process.env.APP_URL = "https://crm.example.test";
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

const { GET } = await import("../src/app/site/[subAccountId]/[slug]/route");
const preview = await import("../src/app/preview/[subAccountId]/[pageId]/html/route");
const siteForm = await import("../src/app/api/forms/site/[pageId]/route");
const pageFrame = await import("../src/app/api/page-frame/route");
const { pagePreviewToken } = await import("@asr/core");
const { decodeFrameContext, encodeFrameContext, FRAME_PARAM, pageFrameScript } = await import("../src/lib/pages-frame");
const { SITE_SANDBOX, SITE_SANDBOX_CLIENT_DOMAIN } = await import("../src/lib/site-html");

const APP = "https://crm.example.test";
const PAGES = "https://pages.cdn.test";
const get = (origin: string, slug = "offer", search = "", headers: Record<string, string> = {}) =>
  GET(new Request(`${origin}/site/${SUB}/${slug}${search}`, { headers: { host: new URL(origin).host, ...headers } }), { params: Promise.resolve({ subAccountId: SUB, slug }) });
const iframe = (html: string) => /<iframe\b[^>]*>/.exec(html)![0];
const attr = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1]?.replace(/&amp;/g, "&");

beforeEach(() => {
  process.env.PUBLIC_PAGES_ORIGIN = PAGES;
  seenVisitors.length = 0;
  submitted = [];
});

describe("the shell at the app's address", () => {
  it("is a full-window frame of the page on the pages host, with the attributes players need", async () => {
    const res = await get(APP);
    const tag = iframe(await res.text());
    expect(res.status).toBe(200);
    expect(attr(tag, "sandbox")!.split(" ").sort()).toEqual("allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads allow-top-navigation-by-user-activation allow-presentation".split(" ").sort());
    expect(attr(tag, "allow")).toBe("autoplay; fullscreen; encrypted-media; picture-in-picture; clipboard-write; web-share");
    expect(tag).toMatch(/\sallowfullscreen[\s>]/);
    expect(attr(tag, "referrerpolicy")).toBe("strict-origin-when-cross-origin");
    expect(attr(tag, "src")!.startsWith(`${PAGES}/site/${SUB}/offer?`)).toBe(true);
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("runs nothing of the page itself on the app's address", async () => {
    const res = await get(APP);
    const html = await res.text();
    const csp = res.headers.get("content-security-policy")!;
    expect(csp).toContain("default-src 'none'");
    expect(csp).toMatch(/script-src 'nonce-[^']+';/);
    expect(csp).not.toMatch(/script-src[^;]*unsafe/);
    for (const no of ["pageScript", "http-equiv", "stylesheet", "<h1>", "commented"]) expect(html).not.toContain(no);
    expect(html.match(/<script/g)).toHaveLength(1);
  });

  it("keeps the page's title, description, link preview and canonical", async () => {
    const html = await (await get(APP)).text();
    expect(html).toContain("<title>Watch &amp; learn</title>");
    expect(html).toContain('<meta name="description" content="Say &quot;hi&quot;">');
    expect(html).toContain('<meta property="og:image" content="https://files.example/a.png">');
    expect(html).toContain('<link rel="canonical" href="https://client.example.com/offer">');
  });

  it("can't be broken out of by a page's name or head", async () => {
    const html = await (await get(APP, "bad-head")).text();
    expect(html.match(/<script/g)).toHaveLength(1);
    expect(html).not.toContain("<script>alert");
  });

  it("passes the visitor's query string (UTMs, asr_ty, asr_c) and the visit on; a link can't set the frame's own parameter", async () => {
    const forged = encodeFrameContext({ url: "https://evil.example/", referrer: "", fields: { visitor_id: VISITOR } });
    const search = `?utm_source=fb&${FRAME_PARAM}=${forged}&asr_ty=o.abc&asr_c=c.def`;
    const src = new URL(attr(iframe(await (await get(APP, "offer", search, { referer: "https://facebook.com/ad" })).text()), "src")!);
    expect([src.searchParams.get("utm_source"), src.searchParams.get("asr_ty"), src.searchParams.get("asr_c")]).toEqual(["fb", "o.abc", "c.def"]);
    expect(src.searchParams.getAll(FRAME_PARAM)).toHaveLength(1);
    const context = decodeFrameContext(src.searchParams.get(FRAME_PARAM))!;
    expect(context.url.startsWith(`${APP}/p/${SUB}/offer?utm_source=fb`)).toBe(true);
    expect(context.referrer).toBe("https://facebook.com/ad");
    expect(context.fields.visitor_id).toBeUndefined();
  });

  it("is used on an agency's own app domain too, never on a client's domain or an unknown host", async () => {
    expect(await (await get("https://app.agency.test")).text()).toContain('id="asr-page"');
    for (const host of ["https://unknown.example.org", "https://client.example.com"]) {
      const res = await get(host);
      expect(await res.text()).not.toContain('id="asr-page"');
      expect(res.headers.get("content-security-policy")).toBe(SITE_SANDBOX);
    }
  });

  it("isn't used when another website frames the page: the opaque sandbox, as before", async () => {
    const res = await get(APP, "offer", "", { "sec-fetch-dest": "iframe", "sec-fetch-site": "cross-site" });
    expect(res.headers.get("content-security-policy")).toBe(SITE_SANDBOX);
    expect(await res.text()).toContain("<h1>Hi</h1>");
  });
});

describe("the page on the pages host", () => {
  it("has a real origin of its own, may be framed by the app only, and stays out of search on its own", async () => {
    const res = await get(PAGES);
    const csp = res.headers.get("content-security-policy")!;
    expect(csp.startsWith(`${SITE_SANDBOX_CLIENT_DOMAIN}; frame-ancestors `)).toBe(true);
    expect(csp).toContain(APP);
    expect(csp).not.toMatch(/frame-ancestors[^;]*(\*|https:(?!\/\/))/);
    expect(res.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(res.headers.get("x-robots-tag")).toBe("noindex, indexifembedded");
    expect(res.headers.get("set-cookie")).toBeNull();
    const html = await res.text();
    expect(html).toContain("<h1>Hi</h1>");
    expect(html).toContain('src="https://player.vimeo.com/video/76979871"');
    expect(html.indexOf("data-asr-frame")).toBeLessThan(html.indexOf("data-asr-tracker"));
  });

  it("shows the visit's own version of the page (split tests) and lets an agency's app domain frame it, not a stranger", async () => {
    const at = (url: string) => `?${FRAME_PARAM}=${encodeFrameContext({ url, referrer: "", fields: { visitor_id: VISITOR } })}`;
    const agency = await get(PAGES, "offer", at(`https://app.agency.test/p/${SUB}/offer`));
    expect(seenVisitors).toEqual([VISITOR]);
    expect(agency.headers.get("content-security-policy")).toContain("https://app.agency.test");
    for (const url of ["https://evil.example/", "https://client.example.com/offer"]) {
      const res = await get(PAGES, "offer", at(url));
      expect(res.headers.get("content-security-policy")).not.toContain(new URL(url).host);
      expect((await res.text()).includes(`{"u":"${APP}/p/${SUB}/offer"`)).toBe(true);
    }
  });

  it("serves custom HTML only: built pages open on the app, missing ones are a sandboxed 404", async () => {
    const built = await get(PAGES, "built", "?a=1");
    expect(built.status).toBe(307);
    expect(built.headers.get("location")).toBe(`${APP}/p/${SUB}/built?a=1`);
    expect((await get(PAGES, "missing")).status).toBe(404);
  });
});

describe("without PUBLIC_PAGES_ORIGIN, or with an unsafe one", () => {
  it("the app's address keeps the opaque sandbox and serves the page itself", async () => {
    for (const value of ["", "off", "https://pages.example.test", APP]) {
      process.env.PUBLIC_PAGES_ORIGIN = value;
      const res = await get(APP);
      expect(res.headers.get("content-security-policy"), value).toBe(SITE_SANDBOX);
      expect(await res.text(), value).toContain("<h1>Hi</h1>");
      expect((await get(PAGES)).headers.get("content-security-policy"), value).toBe(SITE_SANDBOX);
    }
  });
});

describe("previews of a draft", () => {
  const { token } = pagePreviewToken(PAGE);
  const open = (origin: string, search: string) => preview.GET(new Request(`${origin}/preview/${SUB}/${PAGE}/html${search}`, { headers: { host: new URL(origin).host } }), { params: Promise.resolve({ subAccountId: SUB, pageId: PAGE }) });

  it("run on the pages host in a shell, out of search results, only with a valid link", async () => {
    const shell = await open(APP, `?pt=${token}`);
    expect(attr(iframe(await shell.text()), "src")!.startsWith(`${PAGES}/preview/${SUB}/${PAGE}/html?pt=`)).toBe(true);
    expect(shell.headers.get("x-robots-tag")).toBe("noindex");
    const page = await open(PAGES, `?pt=${token}`);
    expect(page.headers.get("content-security-policy")).toContain(SITE_SANDBOX_CLIENT_DOMAIN);
    expect(page.headers.get("x-robots-tag")).toBe("noindex");
    for (const origin of [APP, PAGES]) expect((await open(origin, "?pt=wrong")).status).toBe(403);
  });

  it("the AI builder's preview goes to the pages host without a shell in between", async () => {
    const res = await open(APP, `?pt=${token}&bridge=1`);
    expect(res.status).toBe(307);
    expect(res.headers.get("location")!.startsWith(`${PAGES}/preview/`)).toBe(true);
  });

  it("without the setting: the opaque sandbox", async () => {
    process.env.PUBLIC_PAGES_ORIGIN = "";
    expect((await open(APP, `?pt=${token}`)).headers.get("content-security-policy")).toBe(SITE_SANDBOX);
  });
});

describe("a plain form posted inside the frame", () => {
  const post = (origin: string, extra: Record<string, string> = {}) =>
    siteForm.POST(
      new Request(`${origin}/api/forms/site/${PAGE}`, { method: "POST", headers: { host: new URL(origin).host, "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ name: "Asha", email: "asha@example.com", ...extra }) }),
      { params: Promise.resolve({ pageId: PAGE }) },
    );

  it("shows the thank-you page there, with a real origin", async () => {
    const res = await post(PAGES);
    expect(res.status).toBe(200);
    expect(submitted).toHaveLength(1);
    expect(res.headers.get("content-security-policy")).toBe(SITE_SANDBOX_CLIENT_DOMAIN);
    expect(await res.text()).toContain("Thank you!");
  });

  it("asks the page around it to go to the form's redirect; elsewhere it's a plain redirect as before", async () => {
    const res = await post(PAGES, { _redirect: `${APP}/p/${SUB}/thanks` });
    expect(await res.text()).toContain("asr:navigate");
    const app = await post(APP, { _redirect: `${APP}/p/${SUB}/thanks` });
    expect([app.status, app.headers.get("location")]).toEqual([303, `${APP}/p/${SUB}/thanks`]);
    expect((await post(APP)).headers.get("content-security-policy")).toBe(SITE_SANDBOX);
  });
});

describe("/api/page-frame (custom code sections and editor previews with a player)", () => {
  const load = (host: string, referer?: string) => pageFrame.GET(new Request(`https://${host}/api/page-frame`, { headers: { host, ...(referer ? { referer } : {}) } }));
  it("exists only on the pages host, for the app and clients' verified domains", async () => {
    expect((await load("crm.example.test")).status).toBe(404);
    expect((await load("client.example.com")).status).toBe(404);
    const csp = async (referer: string) => (await load("pages.cdn.test", referer)).headers.get("content-security-policy")!;
    expect(await csp("https://client.example.com/offer")).toContain("https://client.example.com");
    expect(await csp("https://app.agency.test/")).toContain("https://app.agency.test");
    expect(await csp("https://evil.example/")).not.toContain("evil");
  });
});

describe("the page's own script on the pages host", () => {
  const run = (framed = true) => {
    const posted: { type: string; url: string }[] = [];
    const listeners: Record<string, ((e: unknown) => void)[]> = {};
    const location = { href: `${PAGES}/site/${SUB}/offer?a=1`, origin: PAGES, pathname: `/site/${SUB}/offer`, search: `?a=1&${FRAME_PARAM}=x.y`, hash: "" };
    const replaced: string[] = [];
    const document = { baseURI: `${PAGES}/site/${SUB}/offer?a=1`, querySelector: () => null, referrer: "" };
    const w: Record<string, unknown> = { location, addEventListener: (t: string, f: (e: unknown) => void) => (listeners[t] ??= []).push(f) };
    w.parent = framed ? { postMessage: (m: { type: string; url: string }) => posted.push(m) } : w;
    const code = pageFrameScript({ url: `${APP}/p/${SUB}/offer?a=1</script>`, referrer: "https://facebook.com/" });
    expect(code.match(/<\/script>/g)).toHaveLength(1);
    runInNewContext(code.replace(/^<script[^>]*>|<\/script>$/g, ""), { window: w, document, history: { state: null, replaceState: (_s: unknown, _t: string, u: string) => replaced.push(u) }, URL, CSS: { escape: (s: string) => s } });
    return { frame: w.asrFrame as { url: string; out(h: string): string | null; go(h: string): boolean }, posted, listeners, replaced, document, w };
  };

  it("hides the frame's parameter and gives the visit's own address and referrer", () => {
    const { replaced, document } = run();
    expect(replaced).toEqual([`/site/${SUB}/offer?a=1`]);
    expect(document.referrer).toBe("https://facebook.com/");
  });

  it("keeps the page's storage in memory, out of reach of other accounts' pages on the same origin", () => {
    const { w } = run();
    const s = w.localStorage as Storage;
    s.setItem("asr_am", "x");
    expect([s.getItem("asr_am"), s.length, s.key(0), s.getItem("none")]).toEqual(["x", 1, "asr_am", null]);
    expect((run().w.localStorage as Storage).getItem("asr_am")).toBeNull();
    expect((w.sessionStorage as Storage).getItem("asr_am")).toBeNull();
  });

  it("turns the page's links into the app's addresses, leaves other sites alone, and refuses other schemes", () => {
    const { frame, posted } = run();
    expect(frame.out("about")).toBe(`${APP}/p/${SUB}/about`);
    expect(frame.out("https://wa.me/91")).toBe("https://wa.me/91");
    expect(frame.out("javascript:alert(1)")).toBeNull();
    expect(frame.go("javascript:alert(1)")).toBe(false);
    frame.go("about");
    expect(posted).toEqual([{ type: "asr:navigate", url: `${APP}/p/${SUB}/about` }]);
  });

  it("opens links in the whole window, keeps anchors, new tabs and the page's own click handlers", () => {
    const { listeners } = run();
    const click = (href: string, target: string | null = null, defaultPrevented = false) => {
      const a = { tagName: "A", href: new URL(href, `${PAGES}/site/${SUB}/offer?a=1`).href, target, hasAttribute: () => false, getAttribute: (n: string) => (n === "target" ? a.target : null), setAttribute: (n: string, v: string) => void (n === "target" && (a.target = v)) };
      for (const f of listeners.click!) f({ defaultPrevented, composedPath: () => [a] });
      return [a.href, a.target];
    };
    expect(click("about")).toEqual([`${APP}/p/${SUB}/about`, "_top"]);
    expect(click("about", "_blank")).toEqual([`${APP}/p/${SUB}/about`, "_blank"]);
    expect(click("https://other.example/")).toEqual(["https://other.example/", "_top"]);
    expect(click("about", null, true)).toEqual([`${PAGES}/site/${SUB}/about`, null]);
  });
});
