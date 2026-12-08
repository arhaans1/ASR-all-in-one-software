import { describe, expect, it, vi } from "vitest";

vi.mock("@asr/db", async (importOriginal) => ({ ...(await importOriginal<typeof import("@asr/db")>()), getDatabase: vi.fn(), withService: vi.fn() }));

const { warmUrls } = await import("@/lib/public-cache");

describe("warming the edge cache", () => {
  it("asks each address once, at most four at a time, and survives failures", async () => {
    let open = 0;
    let most = 0;
    const seen: string[] = [];
    const fetcher = vi.fn(async (url: string | URL | Request) => {
      open += 1;
      most = Math.max(most, open);
      seen.push(String(url));
      await new Promise((r) => setTimeout(r, 5));
      open -= 1;
      if (String(url).endsWith("/bad")) throw new Error("down");
      return new Response("ok");
    }) as unknown as typeof fetch;
    const urls = Array.from({ length: 9 }, (_, i) => `https://lp.example.com/p${i}`).concat("https://lp.example.com/bad");
    await warmUrls(urls, fetcher);
    expect(seen.sort()).toEqual([...urls].sort());
    expect(most).toBeLessThanOrEqual(4);
  });

  it("does nothing with no addresses", async () => {
    const fetcher = vi.fn() as unknown as typeof fetch;
    await warmUrls([], fetcher);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
