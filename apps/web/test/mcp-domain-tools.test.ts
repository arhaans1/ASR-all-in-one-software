import { beforeEach, describe, expect, it, vi } from "vitest";

// add_domain / verify_domain / attach_domain with the database and Vercel calls replaced: the DNS records to set,
// registering for HTTPS outside the transaction, the funnel's first page as home, the SSL state from that check, admin-only.
vi.mock("server-only", () => ({}));
const calls: unknown[][] = [];
type D = { id: string; hostname: string; status: string; statusDetail: string | null; verification: unknown; checkedAt: Date | null; homePageId: string | null; homePageTitle: string | null; purpose: string; sslAttempts?: number; sslNextRetryAt?: Date | null; sslLastError?: string | null };
let domains: D[] = [];
let robots: string | null = null;
let site: { notFoundPageId: string | null; faviconUrl: string | null } = { notFoundPageId: null, faviconUrl: null };
let vercel: { status: "pending" | "issuing_ssl" | "active" | "error"; detail: string | null; records: { type: "TXT"; name: string; value: string }[]; ssl?: { attempts: number; nextRetryAt: Date | null; lastError: string | null }; www?: { hostname: string; status: string; detail: string | null } } | null = null;
const PAGE = "66666666-6666-4666-8666-666666666666";
const FUNNEL = "77777777-7777-4777-8777-777777777777";
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    vercelDomainsConfigured: () => true,
    setPortalScope: async () => {},
    listDomains: async () => domains,
    addDomain: async (_tx: unknown, _scope: unknown, host: string, home: string | null, purpose = "site") => {
      calls.push(["add", host, home, ...(purpose === "site" ? [] : [purpose])]);
      domains.push({ id: "d1", hostname: host, status: "pending", statusDetail: null, verification: [], checkedAt: null, homePageId: home, homePageTitle: null, purpose });
      return { id: "d1", hostname: host };
    },
    connectClientDomain: async (_run: unknown, host: string) => (calls.push(["vercel_add", host]), vercel),
    checkClientDomain: async (_run: unknown, d: { hostname: string }, opts?: { forceCertIssue?: boolean }) => (calls.push(["vercel_check", d.hostname, ...(opts?.forceCertIssue ? ["force"] : [])]), vercel),
    setDomainStatus: async (_tx: unknown, _s: string, id: string, check: { status: string; detail: string | null; records: unknown; ssl?: { attempts: number; nextRetryAt: Date | null; lastError: string | null } }) => {
      calls.push(["status", id, check.status]);
      Object.assign(domains.find((d) => d.id === id)!, { status: check.status, statusDetail: check.detail, verification: check.records, sslAttempts: check.ssl?.attempts ?? 0, sslNextRetryAt: check.ssl?.nextRetryAt ?? null, sslLastError: check.ssl?.lastError ?? null });
    },
    setDomainHomePage: async (_tx: unknown, _s: string, id: string, page: string | null) => void (calls.push(["home", id, page]), (domains.find((d) => d.id === id)!.homePageId = page)),
    getPage: async (_tx: unknown, _s: string, id: string) => (id === PAGE ? { id } : null),
    listRedirects: async (_tx: unknown, _s: string, id: string) => (calls.push(["list_redirects", id]), [{ id: "r1", path: "/old", target: "/new", permanent: true, hiddenByPage: false }]),
    saveRedirect: async (_tx: unknown, scope: { userId: string }, input: { domainId: string; path: string; target: string; permanent?: boolean }) => {
      calls.push(["save_redirect", scope.userId, input.domainId, input.path, input.target, input.permanent]);
      return { id: "r2", path: real.normalizeRedirectPath(input.path), target: real.normalizeRedirectTarget(input.target), permanent: input.permanent ?? true };
    },
    removeRedirect: async (_tx: unknown, _s: string, id: string) => void calls.push(["remove_redirect", id]),
    removeDomain: async (_tx: unknown, _s: string, id: string) => {
      calls.push(["remove_domain", id]);
      const d = domains.find((x) => x.id === id);
      domains = domains.filter((x) => x.id !== id);
      return d ? { hostname: d.hostname } : null;
    },
    disconnectClientDomain: async (_run: unknown, host: string) => void calls.push(["vercel_remove", host]),
    getRobotsTxt: async () => robots,
    getDomainSiteSettings: async () => ({ robotsTxt: robots, notFoundPageId: site.notFoundPageId, faviconUrl: site.faviconUrl }),
    setDomainSiteSettings: async (_tx: unknown, _s: string, id: string, input: { notFoundPageId?: string | null; faviconUrl?: string | null }) => {
      calls.push(["site", id, input.notFoundPageId, input.faviconUrl]);
      if (input.notFoundPageId !== undefined) site.notFoundPageId = input.notFoundPageId;
      if (input.faviconUrl !== undefined) site.faviconUrl = input.faviconUrl;
    },
    setRobotsTxt: async (_tx: unknown, _s: string, id: string, text: string) => void (calls.push(["robots", id, text]), (robots = text.trim() || null)),
    getFunnel: async (_tx: unknown, _s: string, id: string) => (id === FUNNEL ? { id, steps: [{ kind: "url", pageId: null }, { kind: "page", pageId: "funnel-optin-page" }] } : null),
  };
});

const { domainTools } = await import("../src/lib/mcp/tools-domains");
const SUB = "33333333-2222-4333-8444-555555555555";

function setup(level: string, modules = ["funnels"]) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level, modules, features: {}, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  domainTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

describe("MCP domain tools", () => {
  beforeEach(() => {
    calls.length = 0;
    domains = [];
    robots = null;
    site = { notFoundPageId: null, faviconUrl: null };
    vercel = { status: "pending", detail: "Add the TXT record below to prove you own this domain.", records: [{ type: "TXT", name: "_vercel", value: "vc-domain-verify=abc" }] };
  });

  it("adds a subdomain with a funnel at the root and returns the exact records to set at the registrar", async () => {
    const out = (await setup("admin")("add_domain")({ sub_account_id: SUB, hostname: "https://Offers.Example.co.in/", funnel_id: FUNNEL })) as Record<string, unknown>;
    expect(calls).toEqual([["add", "offers.example.co.in", "funnel-optin-page"], ["vercel_add", "offers.example.co.in"], ["status", "d1", "pending"]]);
    expect(out).toMatchObject({
      created: true,
      hostname: "offers.example.co.in",
      registrableDomain: "example.co.in",
      status: "pending",
      dns: "waiting",
      homePageId: "funnel-optin-page",
      url: "https://offers.example.co.in/",
      dnsRecords: [
        { type: "CNAME", name: "offers", value: "cname.vercel-dns.com", fqdn: "offers.example.co.in" },
        { type: "TXT", name: "_vercel", value: "vc-domain-verify=abc", fqdn: "_vercel.example.co.in" },
      ],
    });
  });

  it("a root domain gets an A record; adding it again returns it and checks it instead", async () => {
    vercel = { status: "pending", detail: null, records: [] };
    const add = setup("admin")("add_domain");
    expect(await add({ hostname: "example.com", home_page_id: PAGE })).toMatchObject({ www: "www.example.com", dnsRecords: [{ type: "A", name: "@", value: "76.76.21.21", fqdn: "example.com" }] });
    calls.length = 0;
    vercel = { status: "active", detail: null, records: [] };
    expect(await add({ hostname: "EXAMPLE.com" })).toMatchObject({ created: false, homeSet: false, status: "active", dnsRecords: [] });
    expect(calls).toEqual([["vercel_check", "example.com"], ["status", "d1", "active"]]);
  });

  it("verify_domain reports DNS and SSL, with nothing left to add at the registrar while the certificate is issued", async () => {
    await setup("admin")("add_domain")({ hostname: "go.example.com" });
    calls.length = 0;
    const verify = setup("admin")("verify_domain");
    expect(await verify({ hostname: "go.example.com" })).toMatchObject({ status: "pending", dns: "waiting", ssl: "pending" });
    vercel = { status: "issuing_ssl", detail: "DNS is verified.", records: [] };
    expect(await verify({ domain_id: "d1" })).toMatchObject({ status: "issuing_ssl", detail: "DNS is verified.", dns: "configured", ssl: "pending", dnsRecords: [] });
    vercel = { status: "active", detail: null, records: [] };
    expect(await verify({ domain_id: "d1" })).toMatchObject({ status: "active", dns: "configured", ssl: "active", dnsRecords: [] });
    await expect(verify({ hostname: "other.example.com" })).rejects.toThrow("isn't connected to this client account");
  });

  it("verify_domain with force_cert_issue asks for the certificate now and reports the attempts and the www. address", async () => {
    await setup("admin")("add_domain")({ hostname: "example.com" });
    calls.length = 0;
    const next = new Date("2027-01-01T10:00:00Z");
    vercel = { status: "issuing_ssl", detail: "DNS is verified.", records: [], ssl: { attempts: 2, nextRetryAt: next, lastError: "dns: 400" }, www: { hostname: "www.example.com", status: "not_pointed", detail: null } };
    const verify = setup("admin")("verify_domain");
    expect(await verify({ hostname: "example.com", force_cert_issue: true })).toMatchObject({ status: "issuing_ssl", ssl: "pending", statusDetail: "DNS is verified.", sslAttempts: 2, nextRetryAt: next, www: "www.example.com", wwwSsl: { status: "not_pointed", detail: null } });
    expect(calls).toEqual([["vercel_check", "example.com", "force"], ["status", "d1", "issuing_ssl"]]);
    Object.assign(domains[0]!, { sslLastAttemptAt: new Date() });
    expect(await verify({ hostname: "example.com", force_cert_issue: true })).toMatchObject({ triedMomentsAgo: true });
    // Only its certificate failed: there's nothing left to add at the registrar.
    vercel = { status: "error", detail: "Add a CAA record.", records: [], ssl: { attempts: 1, nextRetryAt: null, lastError: "caa: 400" } };
    expect(await verify({ hostname: "example.com" })).toMatchObject({ status: "error", statusDetail: "Add a CAA record.", dns: "configured", ssl: "pending", dnsRecords: [] });
    expect(calls.at(-2)).toEqual(["vercel_check", "example.com"]);
  });

  it("attach_domain sets a page, a funnel's first page, or clears it", async () => {
    await setup("admin")("add_domain")({ hostname: "go.example.com" });
    const attach = setup("admin")("attach_domain");
    expect(await attach({ hostname: "go.example.com", home_page_id: PAGE })).toMatchObject({ homePageId: PAGE });
    expect(await attach({ domain_id: "d1", funnel_id: FUNNEL })).toMatchObject({ homePageId: "funnel-optin-page" });
    expect(await attach({ domain_id: "d1", home_page_id: null })).toMatchObject({ homePageId: null });
    await expect(attach({ domain_id: "d1" })).rejects.toThrow("Pass home_page_id");
    await expect(attach({ domain_id: "d1", home_page_id: FUNNEL })).rejects.toThrow("No page with that id");
  });

  it("adds the member portal's domain (purpose portal) for an admin with Courses, without Pages & websites", async () => {
    const add = setup("admin", ["courses"])("add_domain");
    const out = (await add({ hostname: "learn.example.com", purpose: "portal" })) as Record<string, unknown>;
    expect(calls[0]).toEqual(["add", "learn.example.com", null, "portal"]);
    expect(out).toMatchObject({ created: true, purpose: "portal", url: "https://learn.example.com/" });
    expect(out).not.toHaveProperty("homePageId");
    await expect(add({ hostname: "learn2.example.com", purpose: "portal", home_page_id: PAGE })).rejects.toThrow("leave out home_page_id");
    await expect(add({ hostname: "learn.example.com" })).rejects.toThrow("Pages, Funnels & Forms isn't turned on");
    await expect(setup("admin")("add_domain")({ hostname: "learn.example.com" })).rejects.toThrow("already connected here as a portal domain");
    expect(await setup("admin", ["community"])("list_domains")({})).toMatchObject([{ hostname: "learn.example.com", purpose: "portal" }]);
    await expect(setup("user", ["courses"])("add_domain")({ hostname: "x.example.com", purpose: "portal" })).rejects.toThrow("Only admins can manage domains.");
  });

  it("is admin-only with Pages & websites; bad hostnames are refused before anything is saved", async () => {
    await expect(setup("user")("add_domain")({ hostname: "go.example.com" })).rejects.toThrow("Only admins can manage domains.");
    await expect(setup("admin", ["contacts"])("verify_domain")({ hostname: "go.example.com" })).rejects.toThrow("isn't turned on for you");
    await expect(setup("admin")("add_domain")({ hostname: "1.2.3.4" })).rejects.toThrow("not an IP address");
    expect(calls).toEqual([]);
  });

  it("redirects and robots.txt: list, add, remove and set, admin-only", async () => {
    await setup("admin")("add_domain")({ hostname: "go.example.com" });
    calls.length = 0;
    const tool = setup("admin");
    expect(await tool("list_redirects")({ hostname: "go.example.com" })).toEqual({
      domainId: "d1",
      hostname: "go.example.com",
      purpose: "site",
      redirects: [{ id: "r1", path: "/old", target: "/new", permanent: true, hiddenByPage: false }],
      robotsTxt: null,
      robotsTxtServed: "User-agent: *\nAllow: /\nDisallow: /files/\n\nSitemap: https://go.example.com/sitemap.xml\n",
      sitemapUrl: "https://go.example.com/sitemap.xml",
      notFoundPageId: null,
      faviconUrl: null,
    });
    expect(await tool("add_redirect")({ domain_id: "d1", path: "Old-Offer/", target: "shop.example.org/sale", permanent: false })).toEqual({
      id: "r2",
      path: "/old-offer",
      target: "https://shop.example.org/sale",
      permanent: false,
      from: "https://go.example.com/old-offer",
      hiddenByPage: false,
    });
    expect(await tool("remove_redirect")({ redirect_id: "r2" })).toEqual({ removed: true });
    expect(await tool("set_robots_txt")({ hostname: "go.example.com", robots_txt: "User-agent: *\nDisallow: /thanks" })).toEqual({
      hostname: "go.example.com",
      robotsTxt: "User-agent: *\nDisallow: /thanks",
      robotsTxtServed: "User-agent: *\nDisallow: /files/\nDisallow: /thanks\n\nSitemap: https://go.example.com/sitemap.xml\n",
      url: "https://go.example.com/robots.txt",
    });
    expect(calls).toEqual([
      ["list_redirects", "d1"],
      ["save_redirect", "u", "d1", "Old-Offer/", "shop.example.org/sale", false],
      ["list_redirects", "d1"],
      ["remove_redirect", "r2"],
      ["robots", "d1", "User-agent: *\nDisallow: /thanks"],
    ]);
    calls.length = 0;
    expect(await tool("set_site_settings")({ domain_id: "d1", not_found_page_id: PAGE, favicon_url: "https://cdn.example.com/icon.png" })).toEqual({
      hostname: "go.example.com",
      notFoundPageId: PAGE,
      faviconUrl: "https://cdn.example.com/icon.png",
    });
    expect(await tool("set_site_settings")({ domain_id: "d1", favicon_url: null })).toMatchObject({ notFoundPageId: PAGE, faviconUrl: null });
    expect(calls).toEqual([["site", "d1", PAGE, "https://cdn.example.com/icon.png"], ["site", "d1", undefined, null]]);
    calls.length = 0;
    await expect(setup("user")("set_site_settings")({ domain_id: "d1", favicon_url: null })).rejects.toThrow("Only admins can manage domains.");
    await expect(setup("user")("add_redirect")({ domain_id: "d1", path: "/a", target: "/b" })).rejects.toThrow("Only admins can manage domains.");
    await expect(setup("user")("list_redirects")({ domain_id: "d1" })).rejects.toThrow("Only admins can manage domains.");
    await expect(tool("add_redirect")({ hostname: "other.example.com", path: "/a", target: "/b" })).rejects.toThrow("isn't connected");
    expect(calls).toEqual([]);
  });

  it("redirects on a community's domain: found by hostname, deep addresses to its home, updated and removed", async () => {
    domains = [{ id: "p1", hostname: "community.example.com", status: "active", statusDetail: null, verification: [], checkedAt: null, homePageId: null, homePageTitle: null, purpose: "portal" }];
    calls.length = 0;
    const tool = setup("admin");
    const old = "/communities/groups/private-unwind-learning/home";
    expect(await tool("list_redirects")({ hostname: "https://Community.example.com/" })).toMatchObject({ domainId: "p1", purpose: "portal", redirects: [{ id: "r1" }], sitemapUrl: null, robotsTxtServed: null });
    expect(await tool("add_redirect")({ hostname: "community.example.com", path: `https://community.example.com${old}/`, target: "/", permanent: false })).toMatchObject({ path: old, target: "/", permanent: false, from: `https://community.example.com${old}`, hiddenByPage: false });
    // An update without a type leaves it to saveRedirect, which keeps the saved one.
    await tool("add_redirect")({ hostname: "community.example.com", path: old, target: "/groups" });
    expect(await tool("remove_redirect")({ redirect_id: "r2" })).toEqual({ removed: true });
    expect(calls.filter(([c]) => c !== "list_redirects")).toEqual([
      ["save_redirect", "u", "p1", `https://community.example.com${old}/`, "/", false],
      ["save_redirect", "u", "p1", old, "/groups", undefined],
      ["remove_redirect", "r2"],
    ]);
    await expect(setup("user")("add_redirect")({ hostname: "community.example.com", path: old, target: "/" })).rejects.toThrow("Only admins can manage domains.");
  });

  it("remove_domain disconnects by hostname, then releases it at the host; admin-only", async () => {
    domains = [{ id: "d9", hostname: "offers.example.com", status: "active", statusDetail: null, verification: [], checkedAt: null, homePageId: null, homePageTitle: null }];
    await expect(setup("user")("remove_domain")({ sub_account_id: SUB, hostname: "offers.example.com" })).rejects.toThrow(/Only admins/);
    expect(await setup("admin")("remove_domain")({ sub_account_id: SUB, hostname: "Offers.Example.com" })).toEqual({ ok: true, removed: "offers.example.com" });
    expect(calls).toEqual([["remove_domain", "d9"], ["vercel_remove", "offers.example.com"]]);
    await expect(setup("admin")("remove_domain")({ sub_account_id: SUB, hostname: "offers.example.com" })).rejects.toThrow(/isn't connected/);
  });
});
