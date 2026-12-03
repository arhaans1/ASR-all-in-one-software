import { describe, expect, it, vi } from "vitest";

// The /site route (website pages) and the host check, without a database: which sandbox each host gets
// and where the tracking code lands.
const SUB = "11111111-2222-4333-8444-555555555555";
const PAGE = "22222222-2222-4333-8444-555555555555";
vi.mock("server-only", () => ({}));
vi.mock("@asr/db", async (importOriginal) => ({ ...(await importOriginal<typeof import("@asr/db")>()), getDatabase: () => ({}), withAnon: (_db: unknown, fn: (tx: unknown) => unknown) => fn({}) }));
vi.mock("@asr/core/domains", () => ({
  resolveDomain: async (_tx: unknown, host: string) => (host === "client.example.com" ? { subAccountId: SUB, homeSlug: "home" } : host === "other.example.com" ? { subAccountId: "99999999-2222-4333-8444-555555555555", homeSlug: null } : null),
}));
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    getPublishedPage: async (_tx: unknown, sub: string, slug: string) =>
      sub === SUB && slug === "offer" ? { id: PAGE, title: "Offer", content: { html: "<html><head><title>Offer</title></head><body><h1>Hi</h1></body></html>", headCode: "<!--page head-->", bodyCode: "<!--page body-->" } } : null,
    publishedPageTracking: async () => ({ pixelId: "123456789012", siteHead: "<!--site head-->", siteBody: "<!--site body-->", funnelHead: "", funnelBody: "" }),
  };
});
process.env.APP_URL = "https://crm.example.test";

const { GET } = await import("../src/app/site/[subAccountId]/[slug]/route");
const { isAppHost, isOwnClientDomain, requestHost } = await import("../src/lib/hosts");
const { SITE_SANDBOX } = await import("../src/lib/site-html");
const get = (host: string, slug = "offer") => GET(new Request(`https://${host}/site/${SUB}/${slug}`, { headers: { host } }), { params: Promise.resolve({ subAccountId: SUB, slug }) });

describe("website pages: sandbox and tracking by host", () => {
  it("keeps the strict sandbox (opaque origin) on the app's own address", async () => {
    const res = await get("crm.example.test");
    const csp = res.headers.get("content-security-policy")!;
    expect(csp).toBe(SITE_SANDBOX);
    expect(csp).not.toContain("allow-same-origin");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("allows the page's own origin on the client's verified domain", async () => {
    const res = await get("client.example.com");
    expect(res.headers.get("content-security-policy")).toBe(`${SITE_SANDBOX} allow-same-origin`);
  });

  it("keeps the strict sandbox on a domain that belongs to another client account, and on unknown or vercel hosts", async () => {
    for (const host of ["other.example.com", "unknown.example.org", "asr-crm.vercel.app", "localhost"]) {
      expect((await get(host)).headers.get("content-security-policy")).toBe(SITE_SANDBOX);
    }
  });

  it("adds the Pixel and site/page head code before </head> and body code before </body>", async () => {
    const html = await (await get("client.example.com")).text();
    const head = html.slice(0, html.indexOf("</head>"));
    expect(head).toContain("fbq('init','123456789012')");
    expect(head.indexOf("fbevents.js")).toBeLessThan(head.indexOf("<!--site head-->"));
    expect(head.indexOf("<!--site head-->")).toBeLessThan(head.indexOf("<!--page head-->"));
    const tail = html.slice(html.indexOf("<h1>Hi</h1>"), html.indexOf("</body>"));
    expect(tail).toContain("<!--site body-->");
    expect(tail.indexOf("<!--site body-->")).toBeLessThan(tail.indexOf("<!--page body-->"));
  });

  it("answers 404 with the strict sandbox for pages that aren't live", async () => {
    const res = await get("client.example.com", "missing");
    expect(res.status).toBe(404);
    expect(res.headers.get("content-security-policy")).toBe(SITE_SANDBOX);
  });
});

describe("host helpers", () => {
  it("reads the forwarded host without port, lower case", () => {
    expect(requestHost(new Headers({ "x-forwarded-host": "Client.Example.com:443", host: "internal" }))).toBe("client.example.com");
    expect(requestHost(new Headers({ host: "crm.example.test" }))).toBe("crm.example.test");
  });

  it("treats the app's addresses as app hosts and only the account's own verified domain as its client domain", async () => {
    expect(isAppHost("crm.example.test")).toBe(true);
    expect(isAppHost("client.example.com")).toBe(false);
    expect(await isOwnClientDomain("client.example.com", SUB)).toBe(true);
    expect(await isOwnClientDomain("other.example.com", SUB)).toBe(false);
    expect(await isOwnClientDomain("crm.example.test", SUB)).toBe(false);
  });
});
