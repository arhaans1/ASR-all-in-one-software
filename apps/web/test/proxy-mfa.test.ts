import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Two-step sign-in is checked next to the database (lib/session.ts), not in the proxy, which runs at the edge far from
// it: the proxy only signs people in and passes on where they were going.
let claims: Record<string, unknown> | null = null;
let checks = 0;
vi.mock("@supabase/ssr", () => ({ createServerClient: () => ({ auth: { getClaims: async () => ({ data: claims ? { claims } : null }) } }) }));
vi.mock("@asr/db", () => ({
  getDatabase: () => ({}),
  withAnon: (_db: unknown, fn: (tx: unknown) => unknown) => fn({}),
  withUser: (_db: unknown, c: { sub: string }, fn: (tx: unknown) => unknown) => (checks++, fn(c)),
}));
vi.mock("@asr/core/domains", () => ({ resolveDomain: async () => null, publishedPageKind: async () => null, pageSlugRedirect: async () => null }));
vi.mock("@/lib/supabase/env", () => ({ supabaseEnv: () => ({ url: "https://x.supabase.co", key: "k" }) }));

const { proxy } = await import("../src/proxy");
const get = (path: string, headers: Record<string, string> = {}) => proxy(new NextRequest(`https://crm.example.test${path}`, { headers: { host: "crm.example.test", ...headers } }));

describe("proxy: signed-in requests", () => {
  beforeEach(() => {
    checks = 0;
  });

  it("asks the database nothing, and passes on where the visit was going (a browser's own value is replaced)", async () => {
    claims = { sub: "u-with-app", aal: "aal1" };
    const res = await get("/oauth/authorize?client_id=abc", { "x-asr-path": "//evil.example" });
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("x-middleware-request-x-asr-path")).toBe("/oauth/authorize?client_id=abc");
    expect((await get("/api/media/upload")).status).toBe(200);
    expect(checks).toBe(0);
  });

  it("signed-out people still go to the login page", async () => {
    claims = null;
    expect((await get("/agency/x")).headers.get("location")).toBe("https://crm.example.test/login?next=%2Fagency%2Fx");
  });
});
