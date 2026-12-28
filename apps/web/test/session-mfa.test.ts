import { beforeEach, describe, expect, it, vi } from "vitest";

// Two-step sign-in in requireRealUser (lib/session.ts), without Supabase or a database.
let claims: Record<string, unknown> | null = null;
let path: string | null = null;
const factors = new Set<string>();
let checks = 0;
let hint: string | undefined;
vi.mock("server-only", () => ({}));
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), cache: <T,>(fn: T) => fn }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(path ? { "x-asr-path": path } : {}), cookies: async () => ({ get: () => undefined }) }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
  notFound: () => {
    throw new Error("NOT FOUND");
  },
}));
vi.mock("@/lib/supabase/server", () => ({ createSupabaseServerClient: async () => ({ auth: { getClaims: async () => ({ data: claims ? { claims } : null }) } }) }));
vi.mock("@asr/db", () => ({ getDatabase: () => ({}), withUser: (_db: unknown, c: { sub: string }, fn: (tx: unknown) => unknown, page?: string) => (hint = page, fn(c)) }));
vi.mock("@asr/core", () => ({}));
vi.mock("@asr/core/two-factor", () => ({ mfaRequired: async (c: { sub: string }) => (checks++, factors.has(c.sub)) }));

const { asUser, requireRealUser } = await import("../src/lib/session");
const outcome = () => requireRealUser().then((c) => `OK ${c.sub}`, (e: Error) => e.message);

describe("two-step sign-in (requireRealUser)", () => {
  beforeEach(() => {
    factors.clear();
    checks = 0;
    path = null;
  });

  it("someone with an authenticator app and a password-level session goes to the code page, keeping where they were going", async () => {
    claims = { sub: "u-with-app", aal: "aal1", session_id: "s1" };
    factors.add("u-with-app");
    path = "/oauth/authorize?client_id=abc";
    expect(await outcome()).toBe("REDIRECT /auth/mfa?next=%2Foauth%2Fauthorize%3Fclient_id%3Dabc");
    path = "//evil.example";
    expect(await outcome()).toBe("REDIRECT /auth/mfa");
  });

  it("after the code (aal2) nothing is asked; people without an app pass and are remembered briefly", async () => {
    claims = { sub: "u-with-app", aal: "aal2", session_id: "s2" };
    factors.add("u-with-app");
    expect(await outcome()).toBe("OK u-with-app");
    expect(checks).toBe(0);
    claims = { sub: "u-plain", aal: "aal1", session_id: "s3" };
    expect(await outcome()).toBe("OK u-plain");
    expect(await outcome()).toBe("OK u-plain");
    expect(checks).toBe(1);
  });

  it("signed-out people go to the login page", async () => {
    claims = null;
    expect(await outcome()).toBe("REDIRECT /login");
  });
});

describe("asUser", () => {
  it("names the client account of the page the request is for, from its address (only a hint for speed)", async () => {
    claims = { sub: "u-plain", aal: "aal1", session_id: "s4" };
    const id = "a346f0ad-843c-4608-84be-dd043fed151c";
    const from = async (p: string | null) => {
      path = p;
      hint = "unset";
      await asUser(async () => null);
      return hint;
    };
    expect(await from(`/s/${id}/learning/members?page=2`)).toBe(id);
    expect(await from(`/s/${id}`)).toBe(id);
    for (const p of [null, "/", "/agency/x", "/s/not-an-id/contacts", `/s/${id}extra`, `/learn/${id}`]) expect(await from(p)).toBeUndefined();
  });
});
