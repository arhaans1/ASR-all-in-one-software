import { AsyncLocalStorage } from "node:async_hooks";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { AB_COOKIE, LEARN_COOKIE } from "../src/lib/edge-routes";

// Clients' domains without the proxy (docs/FUNNELS.md "Speed (edge cache)"): the CDN rewrites a client domain's page
// visits to the edge-cached /cdn/site/<host>/<slug> and the proxy skips exactly those. Checked with Next's own matching.
vi.mock("@supabase/ssr", () => ({ createServerClient: () => ({ auth: { getClaims: async () => ({ data: null }) } }) }));
vi.mock("@asr/db", () => ({ getDatabase: () => ({}), withAnon: (_db: unknown, fn: (tx: unknown) => unknown) => fn({}) }));
vi.mock("@/lib/supabase/env", () => ({ supabaseEnv: () => ({ url: "https://x.supabase.co", key: "k" }) }));
// Next's request helpers expect the runtime's AsyncLocalStorage (Next sets it up when it serves requests).
(globalThis as { AsyncLocalStorage?: unknown }).AsyncLocalStorage ??= AsyncLocalStorage;
const { config } = await import("../src/proxy");
const { AB_COOKIE: CONFIG_AB_COOKIE, LEARN_COOKIE: CONFIG_LEARN_COOKIE, VSL_PASS_COOKIE, VSL_THANK_YOU_COOKIE, clientDomainRewrites, RESERVED_PATHS } = await import("../next.config");
const { unstable_doesMiddlewareMatch, unstable_getResponseFromNextConfig, getRewrittenUrl } = await import("next/experimental/testing/server");

const env = { APP_URL: "https://crm.example.test", APP_HOSTNAMES: "app.agency.test" };
// Next's test helper doesn't pass values captured by `has` on to the destination (the server does: e2e covers it), so
// the host is a placeholder here.
const nextConfig = { rewrites: async () => ({ beforeFiles: clientDomainRewrites(env).map((r) => ({ ...r, destination: r.destination.replace(":host", "HOST") })), afterFiles: [], fallback: [] }) };

type Visit = { host: string; path: string; headers?: Record<string, string>; cookies?: Record<string, string>; forwarded?: boolean };
const headersOf = (v: Visit) => ({ host: v.host, ...(v.forwarded ? { "x-forwarded-host": v.host } : {}), ...v.headers });
const proxied = (v: Visit) => unstable_doesMiddlewareMatch({ config, url: `https://${v.host}${v.path}`, headers: headersOf(v), cookies: v.cookies });
async function rewritten(v: Visit) {
  const res = await unstable_getResponseFromNextConfig({ url: `https://${v.host}${v.path}`, nextConfig, headers: headersOf(v), cookies: v.cookies });
  const to = getRewrittenUrl(res);
  return to ? new URL(to).pathname : null;
}

describe("a client domain's page visits", () => {
  for (const forwarded of [false, true]) {
    it(`go to the edge-cached page without the proxy (${forwarded ? "x-forwarded-host" : "Host"})`, async () => {
      for (const [path, to] of [
        ["/", "/cdn/site/HOST/_"],
        ["/paid-vsl-strategy-call-watch", "/cdn/site/HOST/paid-vsl-strategy-call-watch"],
        ["/offer?utm_source=facebook&fbclid=Abc123", "/cdn/site/HOST/offer"],
      ] as const) {
        const v = { host: "lp.client.test", path, forwarded };
        expect(proxied(v), path).toBe(false);
        expect(await rewritten(v), path).toBe(to);
      }
    });
  }

  it("use the proxy when the visit needs it, and are then not rewritten", async () => {
    const cases: Visit[] = [
      { host: "lp.client.test", path: "/offer", cookies: { [AB_COOKIE]: "1" } },
      // A signed-in member on a portal domain (docs/COURSES.md "Portal domain"): the proxy sends them to the portal.
      { host: "learn.client.test", path: "/", cookies: { [LEARN_COOKIE]: "x" } },
      { host: "learn.client.test", path: "/calendar", cookies: { [LEARN_COOKIE]: "x" } },
      { host: "lp.client.test", path: "/thank-you?asr_ty=o.abc" },
      { host: "lp.client.test", path: "/watch?v=token" },
      // A paid video's watch pass and after-payment reference (docs/FUNNELS.md "Paid VSL call booking").
      { host: "lp.client.test", path: "/watch", cookies: { [VSL_PASS_COOKIE]: "x" } },
      { host: "lp.client.test", path: "/watch", cookies: { [VSL_THANK_YOU_COOKIE]: "x" } },
      { host: "lp.client.test", path: "/offer", headers: { rsc: "1" } },
      { host: "lp.client.test", path: "/offer", headers: { "next-router-prefetch": "1" } },
      { host: "lp.client.test", path: "/offer", headers: { "next-action": "abc" } },
      { host: "app.someagency.test", path: "/", cookies: { a: "1", "sb-abcdef-auth-token.0": "xyz" } },
      // App paths and everything that isn't a page address.
      { host: "lp.client.test", path: "/login" },
      { host: "lp.client.test", path: "/robots.txt" },
      { host: "lp.client.test", path: "/site-icon" },
      { host: "lp.client.test", path: "/f/6601bc94-0000-4000-8000-000000000000" },
      { host: "lp.client.test", path: "/pay/6601bc94-0000-4000-8000-000000000000" },
      { host: "lp.client.test", path: "/Offer" },
      { host: "lp.client.test", path: `/${"a".repeat(65)}` },
    ];
    for (const v of cases) {
      const label = `${v.path} ${JSON.stringify(v.headers ?? v.cookies ?? {})}`;
      expect(proxied(v), label).toBe(true);
      expect(await rewritten(v), label).toBeNull();
    }
  });

  it("the app's own hosts are never rewritten; their app paths use the proxy", async () => {
    for (const host of ["crm.example.test", "app.agency.test", "localhost", "my-app-git-x.vercel.app"]) {
      expect(await rewritten({ host, path: "/" }), host).toBeNull();
      expect(await rewritten({ host, path: "/some-page" }), host).toBeNull();
      expect(proxied({ host, path: "/s/6601bc94-0000-4000-8000-000000000000/contacts" })).toBe(true);
      expect(proxied({ host, path: "/login" })).toBe(true);
    }
  });

  it("the cached files the proxy never touched stay that way", () => {
    for (const path of ["/_next/static/chunks/a.js", "/icon-192.png", "/favicon.ico", "/api/track/visit", "/api/thumb", "/api/font", "/_asr/form-lite.js", "/_img/media/a/b/c.w640.webp", "/_font/l/AbC_d-1/c491285d6722e4fa/v21", "/_font/s/inter/v13/abc.woff2"]) expect(proxied({ host: "lp.client.test", path }), path).toBe(false);
  });
});

describe("the host", () => {
  it("is captured without a port, and only when it looks like a hostname", () => {
    const rule = clientDomainRewrites(env)[1]!;
    const re = new RegExp(`^${rule.has![0]!.value}$`);
    expect("lp.client.test".match(re)?.groups?.host).toBe("lp.client.test");
    expect("lp.client.test:3000".match(re)?.groups?.host).toBe("lp.client.test");
    expect("evil host/../x".match(re)).toBeNull();
  });
});

describe("reserved paths", () => {
  it("cover every top-level folder of the app (a new one must be added to RESERVED_PATHS and the proxy's matcher)", () => {
    const app = join(__dirname, "../src/app");
    const folders = readdirSync(app).filter((n) => statSync(join(app, n)).isDirectory() && /^[a-z0-9-]+$/.test(n));
    expect(folders.filter((f) => !(RESERVED_PATHS as readonly string[]).includes(f))).toEqual([]);
  });

  it("match the proxy's matcher", () => {
    const literal = (config.matcher as unknown[]).find((m): m is string => typeof m === "string" && m.includes("(?:account|"))!;
    expect(literal).toContain(`(?:${RESERVED_PATHS.join("|")}|`);
  });

  it("uses the same split test cookie in next.config and the app", () => {
    expect(CONFIG_AB_COOKIE).toBe(AB_COOKIE);
  });

  it("uses the same watch pass cookies in next.config, the proxy's matcher and the app", async () => {
    const { PERSONAL_COOKIES } = await import("@asr/core/public-cache");
    expect([VSL_PASS_COOKIE, VSL_THANK_YOU_COOKIE]).toEqual([...PERSONAL_COOKIES]);
    for (const c of [VSL_PASS_COOKIE, VSL_THANK_YOU_COOKIE]) expect(JSON.stringify(config.matcher)).toContain(`"key":"${c}"`);
  });

  it("uses the same portal cookie in next.config, the proxy's matcher and the app", () => {
    expect(CONFIG_LEARN_COOKIE).toBe(LEARN_COOKIE);
    expect(JSON.stringify(config.matcher)).toContain(`"key":"${LEARN_COOKIE}"`);
  });
});
