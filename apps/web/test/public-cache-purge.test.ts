import { afterEach, describe, expect, it, vi } from "vitest";

const revalidateTag = vi.fn();
vi.mock("next/cache", () => ({ revalidateTag: (...args: unknown[]) => revalidateTag(...args), unstable_cache: (fn: () => unknown) => fn }));

const { purgePublicCache } = await import("@/lib/public-cache");

afterEach(() => revalidateTag.mockReset());

describe("purging live pages' edge cache (docs/FUNNELS.md, Speed)", () => {
  it("purges at once, each tag once: the next visit gets the fresh page (the tick and publishing)", () => {
    purgePublicCache(["site:a", "site:a", "domain:lp.example.com"]);
    expect(revalidateTag.mock.calls).toEqual([
      ["site:a", { expire: 0 }],
      ["domain:lp.example.com", { expire: 0 }],
    ]);
  });

  it("never throws", () => {
    revalidateTag.mockImplementation(() => {
      throw new Error("no store");
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect(() => purgePublicCache(["site:a"])).not.toThrow();
    log.mockRestore();
  });
});
