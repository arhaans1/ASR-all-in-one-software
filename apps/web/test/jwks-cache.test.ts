import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const OLD = { kid: "old", kty: "EC", crv: "P-256", x: "a", y: "b" };
const NEW = { kid: "new", kty: "EC", crv: "P-256", x: "c", y: "d" };

function authStub() {
  const calls: unknown[] = [];
  const auth = { getClaims: vi.fn(async (_jwt?: string, opts?: { keys?: unknown[] }) => (calls.push(opts?.keys), { data: { claims: { sub: "u1" } }, error: null })) };
  return { auth, calls };
}

/** A fetch that answers only when `release()` is called, so a test can see whether the request waited for it. */
function heldFetch(keys: unknown[]) {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const fetchMock = vi.fn(async () => {
    await gate;
    return new Response(JSON.stringify({ keys }), { status: 200 });
  });
  return { fetchMock, release: () => release() };
}

async function load() {
  vi.resetModules();
  return import("@/lib/supabase/jwks");
}

describe("kept Supabase signing keys (lib/supabase/jwks.ts)", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://proj.supabase.co");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "sb_publishable_test");
    vi.stubEnv("SUPABASE_JWKS", "");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("an instance's first request fetches the keys and verifies with them", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ keys: [NEW] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const { getClaimsFast } = await load();
    const { auth, calls } = authStub();
    const { data } = await getClaimsFast(auth as never);
    expect(data?.claims?.sub).toBe("u1");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String((fetchMock.mock.calls[0] as unknown[])[0])).toBe("https://proj.supabase.co/auth/v1/.well-known/jwks.json");
    expect(calls).toEqual([[NEW]]);
    // Fresh: the next requests don't fetch again.
    await getClaimsFast(auth as never);
    await getClaimsFast(auth as never);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("an old copy is used at once while a new one is fetched in the background (one fetch for many requests)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { fetchMock, release } = heldFetch([NEW]);
    vi.stubGlobal("fetch", fetchMock);
    const { getClaimsFast, resetSigningKeys } = await load();
    resetSigningKeys([OLD] as never, Date.now() - 11 * 60_000);
    const { auth, calls } = authStub();
    // The fetch is held, yet both requests verify straight away with the old copy.
    await getClaimsFast(auth as never);
    await getClaimsFast(auth as never);
    expect(calls).toEqual([[OLD], [OLD]]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    release();
    await vi.waitFor(async () => {
      await getClaimsFast(auth as never);
      expect(calls.at(-1)).toEqual([NEW]);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("a failed refresh keeps the old copy, and the next request tries again", async () => {
    const fetchMock = vi.fn(async () => new Response("down", { status: 503 }));
    vi.stubGlobal("fetch", fetchMock);
    const { getClaimsFast, resetSigningKeys } = await load();
    resetSigningKeys([OLD] as never, Date.now() - 11 * 60_000);
    const { auth, calls } = authStub();
    await getClaimsFast(auth as never);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await new Promise((r) => setTimeout(r, 0));
    await getClaimsFast(auth as never);
    expect(calls).toEqual([[OLD], [OLD]]);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  });

  it("with no keys at all (Supabase unreachable on a fresh instance) Supabase's client verifies on its own", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    const { getClaimsFast } = await load();
    const { auth } = authStub();
    await getClaimsFast(auth as never);
    expect(auth.getClaims).toHaveBeenCalledWith(undefined, undefined);
  });

  it("SUPABASE_JWKS (the same public keys) spares even the first request the wait, and is replaced in the background", async () => {
    vi.stubEnv("SUPABASE_JWKS", JSON.stringify({ keys: [OLD] }));
    const { fetchMock, release } = heldFetch([NEW]);
    vi.stubGlobal("fetch", fetchMock);
    const { getClaimsFast } = await load();
    const { auth, calls } = authStub();
    await getClaimsFast(auth as never);
    expect(calls).toEqual([[OLD]]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    release();
    await vi.waitFor(async () => {
      await getClaimsFast(auth as never);
      expect(calls.at(-1)).toEqual([NEW]);
    });
  });
});
