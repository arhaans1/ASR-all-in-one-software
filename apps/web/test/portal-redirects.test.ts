import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Saved redirects on a community's own domain (docs/FUNNELS.md "Sitemap, robots.txt and redirects"), in the proxy and in the
// edge-cached copy that answers signed-out visits to one-part addresses.
const SUB = "11111111-2222-4333-8444-555555555555";
const ID = "99999999-2222-4333-8444-555555555555";
const HOST = "community.example.com";
const DEEP = "/communities/groups/private-unwind-learning/home";
const saved = new Map<string, { target: string; permanent: boolean }>();
const asked: string[] = [];
vi.mock("server-only", () => ({}));
vi.mock("@asr/db", async (original) => ({ ...(await original<typeof import("@asr/db")>()), getDatabase: () => ({}), withAnon: (_db: unknown, fn: (tx: unknown) => unknown) => fn({}) }));
const resolveDomain = async (_tx: unknown, host: string) => (host.endsWith("community.example.com") ? { subAccountId: SUB, homeSlug: null, purpose: "portal", portalId: SUB } : null);
vi.mock("@asr/core/domains", () => ({ resolveDomain, publishedPageKind: async () => null, publishedPageLight: async () => false, pageSlugRedirect: async () => null }));
vi.mock("@asr/core", async (original) => ({ ...(await original<typeof import("@asr/core")>()), resolveDomain }));
vi.mock("@asr/core/site-redirects", async (original) => ({
  ...(await original<typeof import("@asr/core/site-redirects")>()),
  // As app.domain_redirect: capitals and a trailing slash don't matter.
  domainRedirect: async (_tx: unknown, host: string, path: string) => (asked.push(path), saved.get(host + path.toLowerCase().replace(/\/+$/, "")) ?? null),
}));
vi.mock("@/lib/public-cache", () => ({ tagPublicRender: async () => {} }));
vi.mock("@/lib/supabase/env", () => ({ supabaseEnv: () => ({ url: "https://x.supabase.co", key: "k" }) }));

const { proxy } = await import("../src/proxy");
const { GET } = await import("../src/app/cdn/site/[host]/[slug]/route");
const visit = (path: string, host = HOST) => proxy(new NextRequest(`https://${host}${path}`, { headers: { host } }));
const cached = (slug: string) => GET(new Request(`https://${HOST}/${slug}`), { params: Promise.resolve({ host: HOST, slug }) });

describe("redirects on a community domain", () => {
  beforeEach(() => {
    asked.length = 0;
    saved.clear();
    saved.set(HOST + DEEP, { target: "/", permanent: false });
    saved.set(`${HOST}/old/permanent`, { target: "/groups", permanent: true });
    saved.set(`${HOST}/old/away`, { target: "https://shop.example.org/sale?ref=1", permanent: true });
    saved.set(`${HOST}/old-home`, { target: "/", permanent: true });
    saved.set(`${HOST}/calendar`, { target: "/elsewhere", permanent: true });
  });

  it("sends a deep old address to the community's home, 302 or 301 as saved", async () => {
    const res = await visit(DEEP);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`https://${HOST}/`);
    const permanent = await visit("/old/permanent");
    expect(permanent.status).toBe(301);
    expect(permanent.headers.get("location")).toBe(`https://${HOST}/groups`);
  });

  it("ignores capitals and a trailing slash, and keeps the query string when the target has none", async () => {
    expect((await visit(`${DEEP}/?utm_source=email&fbclid=AbC`)).headers.get("location")).toBe(`https://${HOST}/?utm_source=email&fbclid=AbC`);
    expect((await visit("/Communities/Groups/Private-Unwind-Learning/Home")).headers.get("location")).toBe(`https://${HOST}/`);
    expect((await visit("/old/away?utm_source=email")).headers.get("location")).toBe("https://shop.example.org/sale?ref=1");
  });

  it("leaves everything else to the portal, and never looks up a redirect for the portal's own pages", async () => {
    for (const path of ["/", "/login", "/calendar", "/groups", `/groups/${ID}`, `/c/${ID}?l=abc`, `/community/${ID}/p/${ID}`]) {
      const res = await visit(path);
      expect(res.headers.get("location"), path).toBeNull();
      expect(res.headers.get("x-middleware-rewrite"), path).toContain(`/learn/${SUB}`);
    }
    expect(asked).toEqual([]);
    const unknown = await visit("/communities/groups/another/home");
    expect(unknown.headers.get("location")).toBeNull();
    expect(unknown.headers.get("x-middleware-rewrite")).toContain(`/learn/${SUB}/communities/groups/another/home`);
    // The app's own API isn't the portal's: no redirect is looked up for it.
    asked.length = 0;
    await visit("/api/anything");
    expect(asked).toEqual([]);
  });

  it("each domain has its own", async () => {
    const res = await visit(DEEP, "other-community.example.com");
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("x-middleware-rewrite")).toContain("/learn/");
  });

  it("signed-out visits to a one-part address: the edge-cached copy goes on too, others sign in", async () => {
    const res = await cached("old-home");
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('<meta http-equiv="refresh" content="1;url=/">');
    for (const slug of ["_", "calendar", "nothing-here"]) {
      const login = await cached(slug);
      expect(login.status, slug).toBe(307);
      expect(login.headers.get("location"), slug).toBe("/login");
    }
  });
});
