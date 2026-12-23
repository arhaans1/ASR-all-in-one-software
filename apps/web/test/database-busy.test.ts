import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// What visitors get while the database is busy (docs/ARCHITECTURE.md "When the database is busy"), and that the sign-in page
// on the app's own address never asks it anything.
const db = vi.hoisted(() => ({ mode: "up" as "up" | "busy" | "hanging" | "broken", asked: 0, site: null as unknown }));
const busy = () => new Error("Failed query: begin", { cause: Object.assign(new Error("(ECHECKOUTTIMEOUT) unable to check out connection from the pool after 15000ms"), { code: "XX000" }) });
const kept = vi.hoisted(() => new Map<string, unknown>());
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({
  // As Next's: answers kept by key, failures not.
  unstable_cache: (fn: () => Promise<unknown>, key: string[]) => async () => {
    const k = key.join("|");
    if (!kept.has(k)) kept.set(k, await fn());
    return kept.get(k);
  },
  revalidateTag: () => kept.clear(),
}));
const answer = async <T,>(value: T): Promise<T> => {
  db.asked++;
  if (db.mode === "busy") throw busy();
  if (db.mode === "broken") throw new Error("a bug");
  if (db.mode === "hanging") return new Promise(() => {});
  return value;
};
vi.mock("@asr/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asr/db")>()),
  getDatabase: () => ({}),
  withAnon: (_db: unknown, fn: (tx: unknown) => Promise<unknown>) => fn({}),
  pingDatabase: () => answer(undefined),
}));
vi.mock("@asr/core", async (importOriginal) => ({ ...(await importOriginal<typeof import("@asr/core")>()), resolveAppDomain: (_tx: unknown, host: string) => answer(host === "app.agency.example" ? { agencyId: "a", name: "Agency", logoUrl: null, primaryColor: null } : null) }));
vi.mock("@asr/core/domains", async (importOriginal) => ({ ...(await importOriginal<typeof import("@asr/core/domains")>()), resolveDomain: () => answer(db.site) }));
vi.mock("@/lib/supabase/env", () => ({ supabaseEnv: () => ({ url: "https://x.supabase.co", key: "k" }) }));
process.env.APP_URL = "https://crm.example.test";

const { appDomainBrand, purgeAppDomainBrands } = await import("../src/lib/app-domain");
const { busyAs503 } = await import("../src/lib/database-busy");
const { GET: health } = await import("../src/app/api/health/route");
const { proxy } = await import("../src/proxy");
const get = (url: string) => proxy(new NextRequest(url, { headers: { host: new URL(url).host, accept: "text/html" } }));

const edge = vi.fn(async (_url: string): Promise<Response> => new Response("no", { status: 500 }));
beforeEach(() => {
  Object.assign(db, { mode: "up", asked: 0, site: null });
  kept.clear();
  edge.mockClear();
  vi.stubGlobal("fetch", edge);
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the sign-in page's look", () => {
  it("on the app's own address, asks the database nothing", async () => {
    for (const host of ["crm.example.test", "localhost", "", "asr-git-x.vercel.app"]) expect(await appDomainBrand(host)).toBeNull();
    expect(db.asked).toBe(0);
  });

  it("on an agency's domain, asks once and keeps the answer until the agency changes it", async () => {
    expect((await appDomainBrand("app.agency.example"))?.name).toBe("Agency");
    expect((await appDomainBrand("app.agency.example"))?.name).toBe("Agency");
    expect(db.asked).toBe(1);
    purgeAppDomainBrands();
    await appDomainBrand("app.agency.example");
    expect(db.asked).toBe(2);
  });

  it("opens without it when the database fails or hangs, and asks again next time", async () => {
    db.mode = "busy";
    expect(await appDomainBrand("app.agency.example")).toBeNull();
    db.mode = "hanging";
    const started = Date.now();
    expect(await appDomainBrand("app.agency.example")).toBeNull();
    expect(Date.now() - started).toBeLessThan(4000);
    db.mode = "up";
    expect((await appDomainBrand("app.agency.example"))?.name).toBe("Agency");
  });
});

describe("answers while the database is busy", () => {
  it("a route says 503 and when to try again; other errors go on", async () => {
    const res = await busyAs503(() => answer(new Response("ok")))();
    expect(res.status).toBe(200);
    db.mode = "busy";
    const failed = await busyAs503(() => answer(new Response("ok")))();
    expect([failed.status, failed.headers.get("retry-after"), failed.headers.get("cache-control")]).toEqual([503, "5", "no-store"]);
    db.mode = "broken";
    await expect(busyAs503(() => answer(new Response("ok")))()).rejects.toThrow("a bug");
  });

  it("the health check doesn't wait for a database that hangs", async () => {
    expect((await health()).status).toBe(200);
    vi.useFakeTimers();
    db.mode = "hanging";
    const res = health();
    await vi.advanceTimersByTimeAsync(5100);
    expect((await res).status).toBe(503);
  });

  it("a page on a client's domain says to try again, not the app's sign-in; signing in goes on", async () => {
    db.mode = "busy";
    const res = await get("https://busy.example.com/offer");
    expect([res.status, res.headers.get("retry-after")]).toEqual([503, "5"]);
    expect((await get("https://busy.example.com/login")).status).toBe(200);
    // Not remembered: the next visit finds it.
    Object.assign(db, { mode: "up", site: { subAccountId: "11111111-2222-4333-8444-555555555555", homeSlug: "home", purpose: "site", portalId: null } });
    expect((await get("https://busy.example.com/offer")).status).toBe(200);
  });
});

describe("the proxy", () => {
  it("answers scanners before anything else runs, on every host", async () => {
    for (const host of ["crm.example.test", "client.example.com"])
      for (const path of ["/wp-login.php", "/xmlrpc.php", "/.env"]) {
        const res = await get(`https://${host}${path}`);
        expect(res.status, host + path).toBe(404);
        expect(res.headers.get("location")).toBeNull();
      }
    expect(db.asked).toBe(0);
    expect(edge).not.toHaveBeenCalled();
  });

  it("finds a domain's account from the edge-cached answer, without the database", async () => {
    edge.mockImplementation(async () => Response.json({ subAccountId: "11111111-2222-4333-8444-555555555555", slug: "home", kind: "sections", dynamic: false }));
    const res = await get("https://cached.example.com/robots.txt");
    expect(res.headers.get("x-middleware-rewrite")).toContain("/site-files/robots.txt");
    expect(edge.mock.calls.map((c) => c[0])).toEqual(["https://crm.example.test/api/site-route/cached.example.com/_"]);
    expect(db.asked).toBe(0);
  });
});
