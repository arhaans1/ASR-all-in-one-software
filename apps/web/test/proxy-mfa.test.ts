import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Two-step sign-in in the proxy, without Supabase or a database: who is signed in (and at which level)
// and whether they have an authenticator app are set per test.
let claims: Record<string, unknown> | null = null;
const factors = new Set<string>();
let checks = 0;
vi.mock("@supabase/ssr", () => ({ createServerClient: () => ({ auth: { getClaims: async () => ({ data: claims ? { claims } : null }) } }) }));
vi.mock("@asr/db", () => ({
  getDatabase: () => ({}),
  withAnon: (_db: unknown, fn: (tx: unknown) => unknown) => fn({}),
  withUser: (_db: unknown, c: { sub: string }, fn: (tx: unknown) => unknown) => fn(c),
}));
vi.mock("@asr/core/two-factor", () => ({ mfaRequired: async (c: { sub: string }) => (checks++, factors.has(c.sub)) }));
vi.mock("@asr/core/domains", () => ({ resolveDomain: async () => null, publishedPageKind: async () => null, pageSlugRedirect: async () => null }));
vi.mock("@/lib/supabase/env", () => ({ supabaseEnv: () => ({ url: "https://x.supabase.co", key: "k" }) }));

const { proxy } = await import("../src/proxy");
const get = (path: string) => proxy(new NextRequest(`https://crm.example.test${path}`, { headers: { host: "crm.example.test" } }));

describe("proxy: two-step sign-in", () => {
  beforeEach(() => {
    factors.clear();
    checks = 0;
  });

  it("someone with an authenticator app and a password-level session goes to the code page, keeping where they were going", async () => {
    claims = { sub: "u-with-app", aal: "aal1" };
    factors.add("u-with-app");
    const res = await get("/oauth/authorize?client_id=abc");
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("https://crm.example.test/auth/mfa?next=%2Foauth%2Fauthorize%3Fclient_id%3Dabc");
    const api = await get("/api/media/upload");
    expect(api.status).toBe(401);
    // The code page and sign-out stay open.
    expect((await get("/auth/mfa")).headers.get("location")).toBeNull();
    expect((await get("/auth/signout")).headers.get("location")).toBeNull();
  });

  it("after the code (aal2) nothing is asked; people without an app pass and are remembered briefly", async () => {
    claims = { sub: "u-with-app", aal: "aal2" };
    factors.add("u-with-app");
    expect((await get("/agency/x")).headers.get("location")).toBeNull();
    expect(checks).toBe(0);
    claims = { sub: "u-plain", aal: "aal1" };
    expect((await get("/")).headers.get("location")).toBeNull();
    expect((await get("/agency/x")).headers.get("location")).toBeNull();
    expect(checks).toBe(1);
  });

  it("signed-out people still go to the login page", async () => {
    claims = null;
    expect((await get("/agency/x")).headers.get("location")).toBe("https://crm.example.test/login?next=%2Fagency%2Fx");
  });
});
