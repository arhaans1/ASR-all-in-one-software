import { AsyncLocalStorage } from "node:async_hooks";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// The isolated pages host (docs/FUNNELS.md "The pages host") answers public pages and what they embed, nothing of the
// app: checked with the real proxy, its matcher, and next.config's rewrites for the addresses the matcher leaves out.
const SUB = "11111111-2222-4333-8444-555555555555";
const PAGE = "22222222-2222-4333-8444-555555555555";
const calls = { supabase: 0, domains: 0 };
vi.mock("@supabase/ssr", () => ({ createServerClient: () => (calls.supabase++, { auth: { getClaims: async () => ({ data: null }), getUser: async () => ({ data: { user: null } }) } }) }));
vi.mock("@asr/db", () => ({ getDatabase: () => ({}), withAnon: (_db: unknown, fn: (tx: unknown) => unknown) => fn({}) }));
vi.mock("@asr/core/domains", () => ({ resolveDomain: async () => (calls.domains++, null), publishedPageKind: async () => "html", pageSlugRedirect: async () => null, publishedPageLight: async () => false }));
vi.mock("@/lib/supabase/env", () => ({ supabaseEnv: () => ({ url: "https://x.supabase.co", key: "k" }) }));
(globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage ??= AsyncLocalStorage;
process.env.APP_URL = "https://crm.example.test";
process.env.PUBLIC_PAGES_ORIGIN = "https://pages.cdn.test";

const { SITE_SANDBOX } = await import("../src/lib/site-html");
const { proxy, config } = await import("../src/proxy");
const { appHostPattern, clientDomainRewrites, pagesHostRewrites } = await import("../next.config");
const { unstable_doesMiddlewareMatch, unstable_getResponseFromNextConfig, getRewrittenUrl } = await import("next/experimental/testing/server");
const env = { APP_URL: process.env.APP_URL, PUBLIC_PAGES_ORIGIN: process.env.PUBLIC_PAGES_ORIGIN };
const nextConfig = { rewrites: async () => ({ beforeFiles: [...pagesHostRewrites(env), ...clientDomainRewrites(env)], afterFiles: [], fallback: [] }) };

const SESSION = "sb-abc-auth-token=base64-secret";
/** What a visit to an address gets, as Next.js decides it: a rewrite before the files, else the proxy. */
async function visit(path: string, host = "pages.cdn.test") {
  const url = `https://${host}${path}`;
  const to = getRewrittenUrl(await unstable_getResponseFromNextConfig({ url, nextConfig, headers: { host } }));
  if (to && !unstable_doesMiddlewareMatch({ config, url, headers: { host } })) return { status: new URL(to).pathname === "/api/page-frame/blocked" ? 404 : 200, headers: new Headers(), rewritten: true };
  const res = await proxy(new NextRequest(url, { headers: { host, cookie: SESSION } }));
  return { status: res.status, headers: res.headers, rewritten: false };
}

describe("the pages host", () => {
  beforeEach(() => void Object.assign(calls, { supabase: 0, domains: 0 }));

  it("answers 404 for the app, its sign-in, portals and APIs, without looking at a session or setting a cookie", async () => {
    for (const path of [
      "/",
      "/login",
      "/signup",
      "/account",
      "/admin",
      "/admin/agencies",
      "/invite/abc",
      "/welcome",
      "/some-page",
      "/auth/callback",
      `/s/${SUB}`,
      `/s/${SUB}/contacts`,
      `/s/${SUB}/contacts/export.csv`,
      `/s/${SUB}/x.png`,
      `/agency/${SUB}/settings`,
      `/learn/${SUB}`,
      `/u/abc`,
      `/w/${SUB}`,
      `/doc/abc`,
      `/invoice/abc`,
      `/cdn/html/x/y`,
      `/preview/${SUB}/${PAGE}?pt=x`,
      `/preview/${SUB}/${PAGE}/html`,
      "/api/mcp",
      "/api/health",
      "/api/jobs/tick",
      "/api/oauth/token",
      `/api/uploads/${SUB}`,
      "/api/comm-hub/files/x",
      "/api/hooks/workflows/key",
      "/api/payments/webhook/x",
      "/api/formsx",
      "/api/forms",
      "/.well-known/oauth-authorization-server",
      `/site/${SUB}/../../login`,
      `/site/${SUB}`,
      "//login",
      "/%6cogin",
    ]) {
      const res = await visit(path);
      expect(res.status, path).toBe(404);
      expect(res.headers.get("set-cookie"), path).toBeNull();
    }
    expect(calls).toEqual({ supabase: 0, domains: 0 });
  });

  it("serves pages, signed previews, forms, bookings, checkouts and the public files they use, without a session", async () => {
    for (const path of [
      `/site/${SUB}/offer`,
      `/site/${SUB}/offer?utm_source=fb&asr_ty=o.x`,
      `/preview/${SUB}/${PAGE}/html?pt=token`,
      "/forms.js",
      "/booking.js",
      "/chat.js",
      `/f/${PAGE}?embed=1`,
      `/book/${PAGE}`,
      `/pay/${PAGE}`,
      `/api/forms/${PAGE}`,
      `/api/forms/${PAGE}/headless`,
      `/api/forms/site/${PAGE}`,
      `/api/book/${PAGE}/slots`,
      `/api/pay/${PAGE}`,
      "/api/geo",
      "/api/page-frame",
      "/_next/static/chunks/a.js",
    ]) {
      const res = await visit(path);
      expect(res.status, path).toBe(200);
      expect(res.headers.get("location"), path).toBeNull();
      expect(res.headers.get("set-cookie") ?? "", path).not.toMatch(/sb-|auth|session-token/);
    }
    expect(calls.supabase).toBe(0);
    expect(calls.domains).toBe(0);
  });

  it("keeps embedded forms, bookings and chats opaque and without cookies: all accounts' pages share this origin", async () => {
    for (const path of [`/f/${PAGE}?embed=1`, `/book/${PAGE}?embed=1`, `/chat/${PAGE}`]) {
      const res = await visit(path);
      expect(res.headers.get("content-security-policy"), path).toBe(SITE_SANDBOX);
      expect(res.headers.get("set-cookie"), path).toBeNull();
    }
    expect((await visit(`/pay/${PAGE}`)).headers.get("content-security-policy")).toBeNull();
    // The app's own forms are unchanged.
    expect((await visit(`/f/${PAGE}`, "crm.example.test")).headers.get("content-security-policy")).toBeNull();
  });

  it("sends a page's app address back to the app", async () => {
    const res = await visit(`/p/${SUB}/about?x=1`);
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe(`https://crm.example.test/p/${SUB}/about?x=1`);
  });

  it("changes nothing on the app's own host", async () => {
    expect((await visit("/login", "crm.example.test")).status).not.toBe(404);
    expect((await visit(`/s/${SUB}/contacts`, "crm.example.test")).headers.get("location")).toContain("/login");
  });

  it("the rewrites are never for the app's hosts, however the setting is filled in", () => {
    for (const PUBLIC_PAGES_ORIGIN of [undefined, "", "off/x?", "https://crm.example.test", "https://x.vercel.app", "http://localhost:3000"]) {
      const rules = pagesHostRewrites({ APP_URL: "https://crm.example.test", PUBLIC_PAGES_ORIGIN });
      for (const r of rules) for (const h of [...(r.has ?? []), ...(r.missing ?? [])]) if ("value" in h && h.value) for (const app of ["crm.example.test", "x.vercel.app", "localhost"]) expect(new RegExp(`^${h.value}$`).test(app)).toBe(false);
    }
    // A client-domain rewrite never takes the pages host.
    expect(new RegExp(`^${appHostPattern(env)}$`).test("pages.cdn.test")).toBe(true);
  });
});
