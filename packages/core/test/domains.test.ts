import { describe, expect, it } from "vitest";
import { apexOfWww, dnsRecordsFor, domainPageLabel, isApexDomain, normalizeHostname, pageLiveUrl, primarySiteDomain, registrableDomain, siteDomains, sortDomainPages, wwwCompanion } from "../src/domains";

describe("domains", () => {
  it("normalises what people paste", () => {
    expect(normalizeHostname(" https://Offers.DrMehta.com/whitening?x=1 ")).toBe("offers.drmehta.com");
    expect(normalizeHostname("drmehta.co.in.")).toBe("drmehta.co.in");
    expect(() => normalizeHostname("192.168.1.1")).toThrow("IP address");
    expect(() => normalizeHostname("not a domain")).toThrow();
    expect(() => normalizeHostname("mysite.vercel.app")).toThrow("your own domain");
  });

  it("knows apex vs subdomain and gives the right DNS records", () => {
    expect(registrableDomain("a.b.clinic.co.in")).toBe("clinic.co.in");
    expect(isApexDomain("clinic.co.in")).toBe(true);
    expect(isApexDomain("offers.drmehta.com")).toBe(false);
    expect(dnsRecordsFor("drmehta.com")).toEqual([{ type: "A", name: "@", value: "76.76.21.21" }]);
    expect(dnsRecordsFor("go.offers.drmehta.com")).toEqual([{ type: "CNAME", name: "go.offers", value: "cname.vercel-dns.com" }]);
  });
});

describe("www. companions", () => {
  it.each(["example.com", "6ddestiny.life", "example.co.in", "example.co.uk", "example.com.au"])("%s is a root domain and gets www.", (host) => {
    expect(isApexDomain(host)).toBe(true);
    expect(wwwCompanion(host)).toBe(`www.${host}`);
    expect(apexOfWww(`www.${host}`)).toBe(host);
  });

  it.each(["learn.example.com", "www.example.com", "www.example.co.in", "learn.example.co.in", "crm.asrmediapro.com", "www.learn.example.com"])("%s is a subdomain and gets none", (host) => {
    expect(isApexDomain(host)).toBe(false);
    expect(wwwCompanion(host)).toBeNull();
  });

  it("only www.<root domain> belongs to a root domain", () => {
    for (const host of ["example.com", "learn.example.com", "www.learn.example.com", "www.com"]) expect(apexOfWww(host)).toBeNull();
  });
});

describe("a domain's page dropdowns", () => {
  const p = (slug: string, published: boolean, used: boolean, live = false) => ({ title: "Sign-up page", slug, published, used, live });

  it("labels a page with its address, and says when it's not published or unused", () => {
    expect(domainPageLabel(p("masterclass", true, true))).toBe("Sign-up page (/masterclass)");
    expect(domainPageLabel(p("masterclass-old", false, false))).toBe("Sign-up page (/masterclass-old · not published · unused)");
    expect(domainPageLabel(p("draft", false, true))).toBe("Sign-up page (/draft · not published)");
    expect(domainPageLabel(p("loose", true, false))).toBe("Sign-up page (/loose · unused)");
  });

  it("lists published pages first, live funnels' steps at the top, and keeps the order otherwise", () => {
    const list = [p("old", false, false), p("draft-step", false, true), p("loose", true, false), p("used-a", true, true), p("used-b", true, true), p("live", true, true, true)];
    expect(sortDomainPages(list).map((x) => x.slug)).toEqual(["live", "used-a", "used-b", "loose", "draft-step", "old"]);
    expect(list[0]!.slug).toBe("old");
  });
});

describe("site domains (never a member portal's)", () => {
  const d = (hostname: string, purpose: "site" | "portal", day: number, more: { status?: "pending" | "active" | "error"; homePageId?: string | null } = {}) => ({
    id: hostname,
    hostname,
    purpose,
    status: more.status ?? ("active" as const),
    homePageId: more.homePageId ?? null,
    createdAt: new Date(Date.UTC(2026, 0, day)),
  });
  const portal = d("community.example.in", "portal", 1);
  const site = d("example.in", "site", 2, { homePageId: "home" });
  const page = { origin: "https://app.test", subAccountId: "acc", pageId: "p1", slug: "offer" };

  it("skips an active portal domain that sorts (and was added) first", () => {
    const list = [portal, site];
    expect(siteDomains(list)).toEqual([site]);
    const domain = primarySiteDomain(list, ["p1", "home"]);
    expect(domain).toBe(site);
    expect(pageLiveUrl(domain, page)).toBe("https://example.in/offer");
    expect(pageLiveUrl(domain, { ...page, pageId: "home" })).toBe("https://example.in/");
  });

  it("falls back to the app's address with only a portal domain, or no active site domain", () => {
    for (const list of [[], [portal], [portal, d("example.in", "site", 2, { status: "pending", homePageId: "p1" })]]) {
      expect(primarySiteDomain(list, ["p1"])).toBeNull();
      expect(pageLiveUrl(primarySiteDomain(list, ["p1"]), page)).toBe("https://app.test/p/acc/offer");
    }
  });

  it("prefers the domain whose home page is one of the pages, then the oldest, then by hostname", () => {
    const old = d("z.example.in", "site", 1);
    const list = [d("a.example.in", "site", 3), site, old];
    expect(primarySiteDomain(list)).toBe(old);
    expect(primarySiteDomain(list, ["other", null])).toBe(old);
    expect(primarySiteDomain(list, ["home"])).toBe(site);
    expect(primarySiteDomain([old, d("b.example.in", "site", 1)])!.hostname).toBe("b.example.in");
    // The one picked for the funnel wins while it's an active site domain; else as before.
    expect(primarySiteDomain(list, ["home"], "a.example.in")!.hostname).toBe("a.example.in");
    expect(primarySiteDomain([...list, portal], ["home"], portal.id)).toBe(site);
    expect(primarySiteDomain([...list, d("new.example.in", "site", 9, { status: "pending" })], ["home"], "new.example.in")).toBe(site);
    expect(primarySiteDomain(list, ["home"], "removed")).toBe(site);
    // The list itself keeps its order.
    expect(list.map((x) => x.hostname)).toEqual(["a.example.in", "example.in", "z.example.in"]);
  });
});
