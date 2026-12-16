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

  it("also asks for the first screen's resized images and fonts, on the page's own domain", async () => {
    const seen: string[] = [];
    const page = `<head><link rel="preload" as="font" href="/api/font?u=%2Fs%2Fa%2Fv1%2Fb.woff2" crossorigin></head><body><img srcset="/api/thumb?w=640&amp;src=x 640w" fetchpriority="high" src="x"></body>`;
    const fetcher = vi.fn(async (url: string | URL | Request) => {
      seen.push(String(url));
      return String(url).endsWith("/p") ? new Response(page, { headers: { "content-type": "text/html; charset=utf-8" } }) : new Response("bytes");
    }) as unknown as typeof fetch;
    await warmUrls(["https://lp.example.com/p", "https://lp.example.com/gone"], fetcher);
    expect(seen.sort()).toEqual(["https://lp.example.com/api/font?u=%2Fs%2Fa%2Fv1%2Fb.woff2", "https://lp.example.com/api/thumb?w=640&src=x", "https://lp.example.com/gone", "https://lp.example.com/p"]);
  });

  it("asks for the pages only when told to leave out their images and fonts (the warm after a deploy)", async () => {
    const seen: string[] = [];
    const page = `<body><img srcset="/_img/media/a/b.w640.webp 640w" fetchpriority="high" src="x"></body>`;
    const fetcher = vi.fn(async (url: string | URL | Request) => {
      seen.push(String(url));
      return new Response(page, { headers: { "content-type": "text/html; charset=utf-8" } });
    }) as unknown as typeof fetch;
    await warmUrls(["https://lp.example.com/p", "https://lp.example.com/q"], fetcher, { assets: false });
    expect(seen.sort()).toEqual(["https://lp.example.com/p", "https://lp.example.com/q"]);
  });

  it("does nothing with no addresses", async () => {
    const fetcher = vi.fn() as unknown as typeof fetch;
    await warmUrls([], fetcher);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
