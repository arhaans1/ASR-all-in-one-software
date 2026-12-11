import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { forgetEmbeddedHeroes, withEmbeddedHero } = await import("@/lib/hero-embed");

const WEBP = Buffer.concat([Buffer.from("RIFF"), Buffer.from([20, 0, 0, 0]), Buffer.from("WEBPVP8 "), Buffer.alloc(8, 1)]);
const page = (path = "acc/other/hero.w330.webp") => `<body><img srcset="/_img/media/${path} 330w" sizes="(max-width: 330px) 100vw, 330px" fetchpriority="high"></body>`;
const image = (bytes: Uint8Array, type = "image/webp") => new Response(bytes, { headers: { "content-type": type, "content-length": String(bytes.byteLength) } });

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://proj.supabase.test/");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "pk");
  forgetEmbeddedHeroes();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("withEmbeddedHero (docs/FUNNELS.md \"Speed\")", () => {
  it("reads the phone's copy from public storage once and puts it in the page", async () => {
    const fetcher = vi.fn(async () => image(WEBP));
    vi.stubGlobal("fetch", fetcher);
    const out = await withEmbeddedHero(page());
    expect(fetcher.mock.calls[0]![0]).toBe("https://proj.supabase.test/storage/v1/object/public/media/acc/other/hero.w330.webp");
    expect(out).toContain(`srcset="data:image/webp;base64,${WEBP.toString("base64")} 330w"`);
    // Kept for the next render (pages rendered for each visit don't read it again).
    expect(await withEmbeddedHero(page())).toBe(out);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("leaves the page as it is for big, missing or non-WebP copies, and pages without one", async () => {
    const big = vi.fn(async () => image(new Uint8Array(21 * 1024)));
    vi.stubGlobal("fetch", big);
    expect(await withEmbeddedHero(page())).toBe(page());
    vi.stubGlobal("fetch", vi.fn(async () => image(WEBP, "image/png")));
    expect(await withEmbeddedHero(page("acc/other/png.w330.webp"))).toBe(page("acc/other/png.w330.webp"));
    vi.stubGlobal("fetch", vi.fn(async () => image(Buffer.from("<svg></svg>xxxxxxxx"))));
    expect(await withEmbeddedHero(page("acc/other/svg.w330.webp"))).toBe(page("acc/other/svg.w330.webp"));
    vi.stubGlobal("fetch", vi.fn(async () => new Response("Not found", { status: 404 })));
    expect(await withEmbeddedHero(page("acc/other/gone.w330.webp"))).toBe(page("acc/other/gone.w330.webp"));
    const none = vi.fn();
    vi.stubGlobal("fetch", none);
    expect(await withEmbeddedHero("<body><img src=x></body>")).toBe("<body><img src=x></body>");
    expect(none).not.toHaveBeenCalled();
    // The big copy's answer was kept: it isn't read again.
    vi.stubGlobal("fetch", big);
    await withEmbeddedHero(page());
    expect(big).toHaveBeenCalledTimes(1);
  });

  it("tries again a minute later when storage can't be reached", async () => {
    let now = 1_000_000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new Error("timeout"))));
    expect(await withEmbeddedHero(page())).toBe(page());
    // Not asked again straight away (a page rendered for each visit doesn't wait on it every time).
    const busy = vi.fn(async () => new Response("busy", { status: 503 }));
    vi.stubGlobal("fetch", busy);
    expect(await withEmbeddedHero(page())).toBe(page());
    expect(busy).not.toHaveBeenCalled();
    now += 61_000;
    expect(await withEmbeddedHero(page())).toBe(page());
    expect(busy).toHaveBeenCalledTimes(1);
    now += 61_000;
    vi.stubGlobal("fetch", vi.fn(async () => image(WEBP)));
    expect(await withEmbeddedHero(page())).toContain("data:image/webp;base64,");
    vi.restoreAllMocks();
  });
});
