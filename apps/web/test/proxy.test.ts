import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The proxy's lookups, without a database: which pages are live, where old addresses moved, custom domains.
const SUB = "11111111-2222-4333-8444-555555555555";
const live = new Map<string, "html" | "sections">();
const movedFrom = new Map<string, string>();
const lookups = { kind: 0, moved: 0 };
vi.mock("@asr/db", () => ({ getDatabase: () => ({}), withAnon: (_db: unknown, fn: (tx: unknown) => unknown) => fn({}) }));
vi.mock("@asr/core/domains", () => ({
  resolveDomain: async (_tx: unknown, host: string) => (host === "client.example.com" ? { subAccountId: SUB, homeSlug: "home" } : null),
  publishedPageKind: async (_tx: unknown, sub: string, slug: string) => (lookups.kind++, live.get(`${sub}/${slug}`) ?? null),
  pageSlugRedirect: async (_tx: unknown, sub: string, slug: string) => (lookups.moved++, movedFrom.get(`${sub}/${slug}`) ?? null),
}));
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

  it("website (HTML) pages are still served raw from /site", async () => {
    live.set(`${SUB}/about`, "html");
    const res = await get(`https://crm.example.test/p/${SUB}/about`);
    expect(res.headers.get("x-middleware-rewrite")).toContain(`/site/${SUB}/about`);
  });
});
