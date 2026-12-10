import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/font/route";

const call = (u?: string) => GET(new Request(`https://lp.example.com/api/font${u === undefined ? "" : `?u=${encodeURIComponent(u)}`}`));

afterEach(() => vi.unstubAllGlobals());

describe("/api/font", () => {
  it("serves Google's font file for a year, with CORS", async () => {
    const fetcher = vi.fn(async () => new Response(new Uint8Array([119, 79, 70, 50]), { headers: { "content-type": "font/woff2" } }));
    vi.stubGlobal("fetch", fetcher);
    const res = await call("/l/font?kit=abc&skey=1&v=v15");
    expect(res.status).toBe(200);
    expect(fetcher.mock.calls[0]![0]).toBe("https://fonts.gstatic.com/l/font?kit=abc&skey=1&v=v15");
    expect(res.headers.get("cache-control")).toContain("immutable");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("content-type")).toBe("font/woff2");
    expect(new Uint8Array(await res.arrayBuffer())).toHaveLength(4);
  });

  it("refuses anything that isn't a Google font file", async () => {
    const fetcher = vi.fn(async () => new Response("<html>", { headers: { "content-type": "text/html" } }));
    vi.stubGlobal("fetch", fetcher);
    for (const u of [undefined, "", "https://evil.com/a.woff2", "//evil.com/a", "/s/a/v1/../x.woff2"]) expect((await call(u)).status).toBe(404);
    expect(fetcher).not.toHaveBeenCalled();
    // Google answering something other than a font is not passed on.
    const res = await call("/s/dmsans/v15/abc.woff2");
    expect(res.status).toBe(404);
    expect(res.headers.get("cache-control")).toBe("public, s-maxage=60");
  });
});
