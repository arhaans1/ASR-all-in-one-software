import { randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

// The /site route (website pages) and the host check, without a database: which sandbox each host gets
// and where the tracking code lands.
const SUB = "11111111-2222-4333-8444-555555555555";
const PAGE = "22222222-2222-4333-8444-555555555555";
vi.mock("server-only", () => ({}));
vi.mock("@asr/db", async (importOriginal) => ({ ...(await importOriginal<typeof import("@asr/db")>()), getDatabase: () => ({}), withAnon: (_db: unknown, fn: (tx: unknown) => unknown) => fn({}) }));
vi.mock("@asr/core/domains", () => ({
  pageSlugRedirect: async (_tx: unknown, sub: string, slug: string) => (sub === SUB && slug === "old-offer" ? "offer" : null),
  resolveDomain: async (_tx: unknown, host: string) => (host === "client.example.com" ? { subAccountId: SUB, homeSlug: "home" } : host === "other.example.com" ? { subAccountId: "99999999-2222-4333-8444-555555555555", homeSlug: null } : null),
}));
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    getPublishedPageForVisitor: async (_tx: unknown, sub: string, slug: string) =>
      sub === SUB && slug === "offer"
        ? { id: PAGE, title: "Offer", content: { html: "<html><head><title>Offer</title></head><body><h1>Hi</h1></body></html>", headCode: "<!--page head-->", bodyCode: "<!--page body-->" }, abVariant: null }
        : sub === SUB && slug === "popup"
          ? { id: PAGE, title: "Popup", content: { html: '<html><head></head><body><button data-asr-popup="6f1d2b8e-5a4c-4d3e-9f2a-1b2c3d4e5f60">Go</button></body></html>' }, abVariant: null }
          : sub === SUB && slug === "apply"
            ? { id: PAGE, title: "Apply", content: { html: '<html><head></head><body><form data-asr-form><input name="email"></form></body></html>' }, abVariant: null }
            : null,
    publishedPageTracking: async () => ({ pixelId: "123456789012", siteHead: "<!--site head-->", siteBody: "<!--site body-->", funnelHead: "", funnelBody: "" }),
  };
});
process.env.APP_URL = "https://crm.example.test";
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

const { GET } = await import("../src/app/site/[subAccountId]/[slug]/route");
const { isAppHost, requestHost } = await import("../src/lib/hosts");
const { CDN_KEY_HEADER, CLIENT_DOMAIN_HEADER, markClientDomain, onClientDomain } = await import("../src/lib/cdn-internal");
const { SITE_SANDBOX, SITE_SANDBOX_CLIENT_DOMAIN } = await import("../src/lib/site-html");
// The proxy marks visits on a client's verified domain (lib/cdn-internal.ts); here client.example.com is SUB's domain.
const proxied = (host: string, extra: Record<string, string> = {}) => {
  const headers = new Headers({ host, ...extra });
  if (host === "client.example.com") markClientDomain(headers, SUB);
  if (host === "other.example.com") markClientDomain(headers, "99999999-2222-4333-8444-555555555555");
  return headers;
};
const get = (host: string, slug = "offer") => GET(new Request(`https://${host}/site/${SUB}/${slug}`, { headers: proxied(host) }), { params: Promise.resolve({ subAccountId: SUB, slug }) });

describe("website pages: sandbox and tracking by host", () => {
  it("sends an old address on to the page's new one (308), and answers 404 for an unknown one", async () => {
    const app = await get("crm.example.test", "old-offer");
    expect(app.status).toBe(308);
    expect(app.headers.get("location")).toBe(`/p/${SUB}/offer`);
    const domain = await get("client.example.com", "old-offer");
    expect(domain.status).toBe(308);
    expect(domain.headers.get("location")).toBe("/offer");
    expect((await get("crm.example.test", "nothing-here")).status).toBe(404);
  });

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
    expect(res.headers.get("content-security-policy")).toBe(SITE_SANDBOX_CLIENT_DOMAIN);
  });

  it("lets players inside the page run on the client's domain: a real origin and the presentation API", () => {
    for (const flag of ["allow-same-origin", "allow-presentation", "allow-scripts", "allow-forms"]) expect(SITE_SANDBOX_CLIENT_DOMAIN.split(" ")).toContain(flag);
    expect(SITE_SANDBOX).not.toMatch(/allow-same-origin|allow-presentation/);
  });

  it("keeps the strict sandbox on a domain that belongs to another client account, and on unknown or vercel hosts", async () => {
    for (const host of ["other.example.com", "unknown.example.org", "asr-crm.vercel.app", "localhost"]) {
      expect((await get(host)).headers.get("content-security-policy")).toBe(SITE_SANDBOX);
    }
  });

  it("adds the Pixel and site/page head code before </head> and body code before </body>", async () => {
    const html = await (await get("client.example.com")).text();
    const head = html.slice(0, html.indexOf("</head>"));
    expect(head).toContain("fbq('init','123456789012',(function(){");
    expect(head.indexOf("fbevents.js")).toBeLessThan(head.indexOf("<!--site head-->"));
    expect(head.indexOf("<!--site head-->")).toBeLessThan(head.indexOf("<!--page head-->"));
    const tail = html.slice(html.indexOf("<h1>Hi</h1>"), html.indexOf("</body>"));
    expect(tail).toContain("<!--site body-->");
    expect(tail.indexOf("<!--site body-->")).toBeLessThan(tail.indexOf("<!--page body-->"));
  });

  it("puts the native tracker first in <head>, with the fields the proxy passed and form autofill on", async () => {
    const fields = Buffer.from(JSON.stringify({ utm_source: "fb", fbc: "fb.1.1764000000000.AbC" })).toString("base64url");
    const res = await GET(new Request(`https://client.example.com/site/${SUB}/offer`, { headers: proxied("client.example.com", { "x-asr-trk": fields }) }), { params: Promise.resolve({ subAccountId: SUB, slug: "offer" }) });
    const html = await res.text();
    expect(html).toMatch(/^<html><head>\s*<script data-asr-tracker>/);
    expect(html.indexOf("data-asr-tracker")).toBeLessThan(html.indexOf("fbevents.js"));
    expect(html.match(/data-asr-tracker/g)).toHaveLength(1);
    expect(html).toContain('"utm_source":"fb"');
    expect(html).toContain("/api/forms/site/");
    // T7: the signed page token for custom events (window.asrTracking.event) and the Lead switch.
    expect(html).toContain(`"k":"${PAGE}.`);
    expect(html).toContain('"l":true');
  });

  it("adds the forms script only to pages with custom forms or pop-up buttons (8b)", async () => {
    expect(await (await get("client.example.com")).text()).not.toContain("/forms.js");
    // Pop-up buttons only: the small loader that asks for forms.js after the page loads, not the script tag.
    const popup = await (await get("client.example.com", "popup")).text();
    expect(popup.match(/data-asr-forms-later/g)).toHaveLength(1);
    expect(popup).not.toMatch(/src="\/forms\.js"/);
    expect(popup.indexOf("data-asr-tracker")).toBeLessThan(popup.indexOf("/forms.js"));
    // A custom form needs forms.js at once: the deferred script tag.
    const form = await (await get("client.example.com", "apply")).text();
    expect(form.match(/src="\/forms\.js"/g)).toHaveLength(1);
    expect(form).not.toContain("data-asr-forms-later");
    expect(form.indexOf("data-asr-tracker")).toBeLessThan(form.indexOf("/forms.js"));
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

  it("treats the app's addresses as app hosts", () => {
    expect(isAppHost("crm.example.test")).toBe(true);
    expect(isAppHost("client.example.com")).toBe(false);
  });

  it("counts a visit as on the client's own domain only when the proxy marked it, for that account", () => {
    expect(onClientDomain(proxied("client.example.com"), SUB)).toBe(true);
    expect(onClientDomain(proxied("other.example.com"), SUB)).toBe(false);
    // A browser sending the header itself doesn't know the key.
    expect(onClientDomain(new Headers({ [CLIENT_DOMAIN_HEADER]: SUB }), SUB)).toBe(false);
    expect(onClientDomain(new Headers({ [CLIENT_DOMAIN_HEADER]: SUB, [CDN_KEY_HEADER]: "x".repeat(32) }), SUB)).toBe(false);
  });

  it("a forged mark gets the strict sandbox", async () => {
    const res = await GET(new Request(`https://client.example.com/site/${SUB}/offer`, { headers: { host: "client.example.com", [CLIENT_DOMAIN_HEADER]: SUB } }), { params: Promise.resolve({ subAccountId: SUB, slug: "offer" }) });
    expect(res.headers.get("content-security-policy")).toBe(SITE_SANDBOX);
    expect(res.headers.get("server-timing")).toMatch(/^page;dur=\d+, tracking;dur=\d+, total;dur=\d+/);
  });
});
