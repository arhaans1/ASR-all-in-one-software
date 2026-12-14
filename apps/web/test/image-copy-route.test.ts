import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/cdn/img/[...path]/route";
import { imageVariantRewrites } from "../next.config";

const call = (path: string) => GET(new Request(`https://lp.client.test/cdn/img/${path}`), { params: Promise.resolve({ path: path.split("/") }) });
const webp = (body = "RIFFxxxxWEBP", extra: Record<string, string> = {}) =>
  new Response(body, { headers: { "content-type": "image/webp", "content-length": String(body.length), "set-cookie": "__cf_bm=x; Domain=supabase.co", ...extra } });

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://proj.supabase.test");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "pk");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("/cdn/img (stored image copies on pages' own domains)", () => {
  it("passes the public copy through with a year's cache and without storage's cookie", async () => {
    const fetcher = vi.fn(async () => webp());
    vi.stubGlobal("fetch", fetcher);
    const res = await call("acc/other/abc.w640.webp");
    expect(fetcher.mock.calls[0]![0]).toBe("https://proj.supabase.test/storage/v1/object/public/media/acc/other/abc.w640.webp");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/webp");
    expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, s-maxage=31536000, immutable");
    expect(res.headers.get("cdn-cache-control")).toBe("public, max-age=31536000, immutable");
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(res.headers.get("vary")).toBeNull();
    expect(await res.text()).toBe("RIFFxxxxWEBP");
  });

  it("serves only copy names: no originals, other files or climbing out", async () => {
    const fetcher = vi.fn(async () => webp());
    vi.stubGlobal("fetch", fetcher);
    for (const path of ["acc/other/abc.png", "acc/other/abc.webp", "acc/video.w640.mp4", "../secret/abc.w640.webp", "acc/%2e%2e/abc.w640.webp", ".hidden/abc.w640.webp"]) {
      const res = await call(path);
      expect(res.status, path).toBe(404);
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("a missing copy is a briefly cached 404; storage trouble isn't cached", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 400 })));
    const missing = await call("acc/abc.w320.webp");
    expect(missing.status).toBe(404);
    expect(missing.headers.get("cache-control")).toBe("public, s-maxage=600");
    vi.stubGlobal("fetch", vi.fn(async () => new Response("down", { status: 503 })));
    const down = await call("acc/abc.w320.webp");
    expect(down.status).toBe(502);
    expect(down.headers.get("cache-control")).toBe("no-store");
    vi.stubGlobal("fetch", vi.fn(async () => webp("<html>", { "content-type": "text/html" })));
    expect((await call("acc/abc.w320.webp")).status).toBe(404);
  });

  it("is where /_img/media/<copy> goes", () => {
    const [rule] = imageVariantRewrites();
    expect(rule!.destination).toBe("/cdn/img/:path");
    expect(rule!.source.startsWith("/_img/media/:path(")).toBe(true);
  });
});
