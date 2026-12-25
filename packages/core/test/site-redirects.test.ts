import { withAnon, withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addDomain,
  createAgency,
  createPage,
  createSubAccount,
  domainRedirect,
  domainSettings,
  domainSiteFiles,
  getDomainSiteSettings,
  getRobotsTxt,
  listRedirects,
  normalizeRedirectPath,
  normalizeRedirectTarget,
  publishPage,
  redirectLocation,
  removeRedirect,
  robotsTxt,
  saveRedirect,
  setDomainSiteSettings,
  setPageSeo,
  setRobotsTxt,
  sitemapXml,
} from "../src";

describe("site redirects: helpers", () => {
  it("normalizes the old address people type or paste", () => {
    expect(normalizeRedirectPath(" https://Offers.Example.com/Old-Page/?utm=x#top ")).toBe("/old-page");
    expect(normalizeRedirectPath("old-page")).toBe("/old-page");
    expect(normalizeRedirectPath("/blog//2024/post/")).toBe("/blog/2024/post");
    expect(normalizeRedirectPath("/café menu")).toBe("/caf%c3%a9%20menu");
    expect(() => normalizeRedirectPath("/")).toThrow("home address");
    expect(() => normalizeRedirectPath("https://x.example.com")).toThrow("home address");
    expect(() => normalizeRedirectPath("/bad%zz")).toThrow("%-code");
    expect(() => normalizeRedirectPath(`/${"a".repeat(600)}`)).toThrow();
  });

  it("accepts a path on the domain or a full http(s) link", () => {
    expect(normalizeRedirectTarget("/new-page?x=1")).toBe("/new-page?x=1");
    expect(normalizeRedirectTarget("shop.example.org/sale")).toBe("https://shop.example.org/sale");
    expect(normalizeRedirectTarget("http://Example.org")).toBe("http://example.org/");
    for (const bad of ["", "//evil.example", "javascript:alert(1)", "ftp://x.example", "localhost", "/a b"]) expect(() => normalizeRedirectTarget(bad)).toThrow();
  });

  it("keeps the visitor's query string only when the target has none", () => {
    expect(redirectLocation("/new", "https://a.example.com", "?utm_source=fb")).toBe("https://a.example.com/new?utm_source=fb");
    expect(redirectLocation("https://b.example.org/x?ref=1", "https://a.example.com", "?utm_source=fb")).toBe("https://b.example.org/x?ref=1");
    expect(redirectLocation("https://b.example.org/", "https://a.example.com", "")).toBe("https://b.example.org/");
  });

  it("builds robots.txt and sitemap.xml", () => {
    expect(robotsTxt(null, "a.example.com")).toBe("User-agent: *\nAllow: /\nDisallow: /files/\n\nSitemap: https://a.example.com/sitemap.xml\n");
    expect(robotsTxt({ robots: "User-agent: *\nDisallow: /thanks" }, "a.example.com")).toBe("User-agent: *\nDisallow: /files/\nDisallow: /thanks\n\nSitemap: https://a.example.com/sitemap.xml\n");
    expect(robotsTxt({ robots: "User-agent: *\nSitemap: https://x.example/s.xml" }, "a.example.com")).toBe("User-agent: *\nDisallow: /files/\nSitemap: https://x.example/s.xml\n");
    // Library files' public links are closed to every crawler: each named group, and everyone else.
    expect(robotsTxt({ robots: "User-agent: Googlebot\n# and\nuser-agent: Bingbot\nAllow: /" }, "a.example.com")).toBe(
      "User-agent: Googlebot\n# and\nuser-agent: Bingbot\nDisallow: /files/\nAllow: /\n\nUser-agent: *\nDisallow: /files/\n\nSitemap: https://a.example.com/sitemap.xml\n",
    );
    const xml = sitemapXml({ robots: null, home: "home", pages: [{ slug: "about", updatedAt: "2026-11-02T10:00:00Z" }, { slug: "home", updatedAt: "2026-11-01T00:00:00Z" }, { slug: "x&y", updatedAt: null }] }, "a.example.com");
    expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    expect(xml.indexOf("<loc>https://a.example.com/</loc><lastmod>2026-11-01T00:00:00.000Z</lastmod>")).toBeGreaterThan(0);
    expect(xml).toContain("<loc>https://a.example.com/about</loc><lastmod>2026-11-02T10:00:00.000Z</lastmod>");
    expect(xml).toContain("<loc>https://a.example.com/x&amp;y</loc></url>");
    expect(xml).not.toContain("/home</loc>");
  });
});

describe("site redirects: database", () => {
  let t: TestDb;
  let owner: string;
  let agencyId: string;
  let subAccountId: string;
  let domainId: string;
  let homeId: string;
  let draftId: string;
  const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
  const anon = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);
  const scope = () => ({ agencyId, subAccountId, userId: owner });
  const content = () => ({ theme: { primaryColor: "#4f46e5", style: "light", font: "sans" }, seo: { title: "", description: "" }, sections: [] }) as never;

  beforeAll(async () => {
    t = await createTestDb();
    owner = await t.createUser("owner@example.com");
    agencyId = await as((tx) => createAgency(tx, { name: "Bright Agency", slug: "bright" }));
    subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
    const home = await as((tx) => createPage(tx, scope(), { title: "Home", slug: "home", content: content() }));
    homeId = home.id;
    await as((tx) => publishPage(tx, subAccountId, home.id));
    draftId = (await as((tx) => createPage(tx, scope(), { title: "Draft", slug: "draft", content: content() }))).id;
    domainId = (await as((tx) => addDomain(tx, { agencyId, subAccountId }, "Offers.Example.com", home.id))).id;
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  it("saves, lists, replaces and removes redirects; visitors are sent on", async () => {
    const r = await as((tx) => saveRedirect(tx, scope(), { domainId, path: "/Old-Offer/", target: "/home" }));
    expect(r).toMatchObject({ path: "/old-offer", target: "/home", permanent: true });
    // Saving the same address again changes its target.
    await as((tx) => saveRedirect(tx, scope(), { domainId, path: "old-offer", target: "shop.example.org/sale", permanent: false }));
    await as((tx) => saveRedirect(tx, scope(), { domainId, path: "/home", target: "/x" }));
    const list = await as((tx) => listRedirects(tx, subAccountId, domainId));
    expect(list.map((x) => [x.path, x.target, x.permanent, x.hiddenByPage])).toEqual([
      ["/home", "/x", true, true],
      ["/old-offer", "https://shop.example.org/sale", false, false],
    ]);
    await expect(as((tx) => saveRedirect(tx, scope(), { domainId, path: "/loop", target: "https://offers.example.com/loop/" }))).rejects.toThrow("itself");
    expect(await anon((tx) => domainRedirect(tx, "offers.example.com", "/OLD-OFFER"))).toEqual({ target: "https://shop.example.org/sale", permanent: false });
    expect(await anon((tx) => domainRedirect(tx, "offers.example.com", "/missing"))).toBeNull();
    await as((tx) => removeRedirect(tx, subAccountId, list[0]!.id));
    await expect(as((tx) => removeRedirect(tx, subAccountId, list[0]!.id))).rejects.toThrow("No redirect");
    expect(await as((tx) => listRedirects(tx, subAccountId, domainId))).toHaveLength(1);
  });

  it("work on a community's domain too: hidden only by the portal's own pages; an update keeps the type unless it's passed", async () => {
    const portal = (await as((tx) => addDomain(tx, { agencyId, subAccountId }, "community.example.com", null, "portal"))).id;
    const path = "/communities/groups/private-unwind-learning/home";
    await as((tx) => saveRedirect(tx, scope(), { domainId: portal, path: `https://community.example.com${path}/`, target: "https://community.example.com/", permanent: false }));
    await as((tx) => saveRedirect(tx, scope(), { domainId: portal, path: "/calendar", target: "/groups" }));
    // The account's page at /home isn't on this domain.
    await as((tx) => saveRedirect(tx, scope(), { domainId: portal, path: "/home", target: "/" }));
    expect(await as((tx) => saveRedirect(tx, scope(), { domainId: portal, path, target: "/" }))).toMatchObject({ target: "/", permanent: false });
    expect((await as((tx) => listRedirects(tx, subAccountId, portal))).map((x) => [x.path, x.permanent, x.hiddenByPage])).toEqual([
      ["/calendar", true, true],
      [path, false, false],
      ["/home", true, false],
    ]);
    expect(await anon((tx) => domainRedirect(tx, "community.example.com", `${path.toUpperCase()}/`))).toEqual({ target: "/", permanent: false });
    expect(await anon((tx) => domainRedirect(tx, "offers.example.com", path))).toBeNull();
  });

  it("robots.txt and the sitemap's pages", async () => {
    await as((tx) => setRobotsTxt(tx, subAccountId, domainId, "User-agent: *\r\nDisallow: /thanks\r\n"));
    expect(await as((tx) => getRobotsTxt(tx, subAccountId, domainId))).toBe("User-agent: *\nDisallow: /thanks");
    const files = await anon((tx) => domainSiteFiles(tx, "offers.example.com"));
    expect(files).toMatchObject({ robots: "User-agent: *\nDisallow: /thanks", home: "home" });
    expect(files!.pages.map((p) => p.slug)).toEqual(["home"]);
    await as((tx) => setRobotsTxt(tx, subAccountId, domainId, "  "));
    expect(await as((tx) => getRobotsTxt(tx, subAccountId, domainId))).toBeNull();
    expect(await anon((tx) => domainSiteFiles(tx, "nope.example.com"))).toBeNull();
  });

  it("pages hidden from search engines leave the sitemap; the share image is checked", async () => {
    const thanks = await as((tx) => createPage(tx, scope(), { title: "Thanks", slug: "thanks", content: content() }));
    await as((tx) => publishPage(tx, subAccountId, thanks.id));
    expect((await anon((tx) => domainSiteFiles(tx, "offers.example.com")))!.pages.map((p) => p.slug)).toEqual(["home", "thanks"]);
    const seo = await as((tx) => setPageSeo(tx, subAccountId, thanks.id, { noindex: true, image: "https://cdn.example.com/share.png" }));
    expect(seo).toEqual({ title: "", description: "", noindex: true, image: "https://cdn.example.com/share.png" });
    // Draft only until published.
    expect((await anon((tx) => domainSiteFiles(tx, "offers.example.com")))!.pages.map((p) => p.slug)).toEqual(["home", "thanks"]);
    await as((tx) => publishPage(tx, subAccountId, thanks.id));
    expect((await anon((tx) => domainSiteFiles(tx, "offers.example.com")))!.pages.map((p) => p.slug)).toEqual(["home"]);
    await expect(as((tx) => setPageSeo(tx, subAccountId, thanks.id, { image: "http://cdn.example.com/a.png" }))).rejects.toThrow("https://");
    // Other fields are kept.
    expect(await as((tx) => setPageSeo(tx, subAccountId, thanks.id, { title: "Thank you" }))).toMatchObject({ title: "Thank you", noindex: true, image: "https://cdn.example.com/share.png" });
  });

  it("the 404 page and favicon: the account's own pages and https links only; visitors get them once published", async () => {
    await as((tx) => setDomainSiteSettings(tx, subAccountId, domainId, { notFoundPageId: draftId, faviconUrl: " https://cdn.example.com/icon.png " }));
    expect(await as((tx) => getDomainSiteSettings(tx, subAccountId, domainId))).toMatchObject({ notFoundPageId: draftId, faviconUrl: "https://cdn.example.com/icon.png" });
    // A draft isn't shown.
    expect(await anon((tx) => domainSettings(tx, "offers.example.com"))).toEqual({ notFound: null, favicon: "https://cdn.example.com/icon.png" });
    await as((tx) => publishPage(tx, subAccountId, draftId));
    expect(await anon((tx) => domainSettings(tx, "offers.example.com"))).toEqual({ notFound: "draft", favicon: "https://cdn.example.com/icon.png" });
    await expect(as((tx) => setDomainSiteSettings(tx, subAccountId, domainId, { faviconUrl: "javascript:alert(1)" }))).rejects.toThrow("https://");
    await expect(as((tx) => setDomainSiteSettings(tx, subAccountId, domainId, { notFoundPageId: "00000000-0000-4000-8000-000000000000" }))).rejects.toThrow("Pick one of this client account's pages");
    // Omitted fields are kept; null clears.
    await as((tx) => setDomainSiteSettings(tx, subAccountId, domainId, { faviconUrl: null }));
    expect(await as((tx) => getDomainSiteSettings(tx, subAccountId, domainId))).toMatchObject({ notFoundPageId: draftId, faviconUrl: null });
    expect(await anon((tx) => domainSettings(tx, "nope.example.com"))).toBeNull();
    void homeId;
  });
});
