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

  // Image and font copies stay at the edge location that asked (this server's own), so warming them helps no visitor.
  it("asks for the pages only, never the images and fonts on them", async () => {
    const seen: string[] = [];
    const page = `<head><link rel="preload" as="font" href="/_font/l/k/1/v2" crossorigin></head><body><img srcset="/_img/media/a/b.w640.webp 640w, /api/thumb?w=960&amp;src=x 960w" fetchpriority="high" src="x"></body>`;
    const fetcher = vi.fn(async (url: string | URL | Request) => {
      seen.push(String(url));
      return new Response(page, { headers: { "content-type": "text/html; charset=utf-8" } });
    }) as unknown as typeof fetch;
    expect(await warmUrls(["https://lp.example.com/p", "https://lp.example.com/q"], fetcher)).toBe(2);
    expect(seen.sort()).toEqual(["https://lp.example.com/p", "https://lp.example.com/q"]);
  });

  it("does nothing with no addresses", async () => {
    const fetcher = vi.fn() as unknown as typeof fetch;
    await warmUrls([], fetcher);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
