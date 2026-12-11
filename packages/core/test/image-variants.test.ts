import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { cssImages, firstScreenAssets, speedUpHtml } from "../src/html-speed";
import { makeImageVariants, pageImageVariants, pickVariant, runImageVariants, storedCopies, variantPath, variantSrcset, variantWidths, type VariantStore } from "../src/image-variants";

const storage = "https://x.supabase.co/storage/v1/object/public/";
const PATH = "acc-1/brand/hero.png";
const images = { [PATH]: { width: 2400, height: 1200, variants: [320, 640, 960, 1280, 1920] } };

describe("image copy widths and names", () => {
  it("makes the page widths clearly below the image and one at its own width (at most 1920)", () => {
    expect(variantWidths(4000)).toEqual([320, 640, 960, 1280, 1920]);
    expect(variantWidths(1920)).toEqual([320, 640, 960, 1280, 1920]);
    expect(variantWidths(1000)).toEqual([320, 640, 1000]);
    expect(variantWidths(300)).toEqual([300]);
    expect(variantWidths(0)).toEqual([]);
  });

  it("names copies next to the original", () => {
    expect(variantPath("a/b/c.png", 640)).toBe("a/b/c.w640.webp");
    expect(variantPath("a/b/c.webp", 1920)).toBe("a/b/c.w1920.webp");
  });

  it("finds a page image's copies by its storage address and builds a srcset", () => {
    expect(storedCopies(`${storage}media/${PATH}`, storage, images)).toEqual({ path: PATH, widths: [320, 640, 960, 1280, 1920] });
    expect(storedCopies(`${storage}media/other.png`, storage, images)).toBeNull();
    expect(storedCopies(`${storage}branding/${PATH}`, storage, images)).toBeNull();
    expect(variantSrcset(PATH, [320, 640, 960], 500)).toBe("/_img/media/acc-1/brand/hero.w320.webp 320w, /_img/media/acc-1/brand/hero.w640.webp 640w");
    expect(pickVariant([320, 640, 960], 2000)).toBe(960);
  });
});

describe("making copies", () => {
  it("makes WebP copies of a PNG at its widths", async () => {
    const png = await sharp({ create: { width: 1200, height: 600, channels: 3, background: "#3366cc" } }).png().toBuffer();
    const made = await makeImageVariants(png);
    expect(made?.width).toBe(1200);
    expect(made?.height).toBe(600);
    expect(made?.copies.map((c) => c.width)).toEqual([320, 640, 960, 1200]);
    const meta = await sharp(made!.copies[1]!.data).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(["webp", 640, 320]);
  });

  it("answers null for bytes that aren't an image", async () => {
    expect(await makeImageVariants(new Uint8Array([1, 2, 3, 4]))).toBeNull();
  });

  it("the job stores the copies and records them; unreadable or missing images get none; storage errors retry", async () => {
    const png = await sharp({ create: { width: 700, height: 400, channels: 3, background: "#ff0000" } }).png().toBuffer();
    const due = [
      { id: "1", path: "a/brand/ok.png", mime: "image/png", width: null, height: null },
      { id: "2", path: "a/brand/broken.png", mime: "image/png", width: null, height: null },
      { id: "3", path: "a/brand/gone.png", mime: "image/png", width: null, height: null },
      { id: "4", path: "a/brand/down.png", mime: "image/png", width: null, height: null },
    ];
    const queries: string[] = [];
    const tx = {
      execute: async (q: { queryChunks: unknown[] }) => {
        const text = JSON.stringify(q.queryChunks);
        queries.push(text);
        return text.includes("image_variants_due") ? due : [];
      },
    };
    const run = (<T,>(fn: (t: never) => Promise<T>) => fn(tx as never)) as Parameters<typeof runImageVariants>[0];
    const put: string[] = [];
    const store: VariantStore = {
      get: async (path) => {
        if (path.endsWith("ok.png")) return new Uint8Array(png);
        if (path.endsWith("broken.png")) return new Uint8Array([9, 9, 9]);
        if (path.endsWith("gone.png")) return null;
        throw new Error("Storage read failed (503)");
      },
      put: async (path, data, mime) => {
        expect(mime).toBe("image/webp");
        expect(data.byteLength).toBeGreaterThan(0);
        put.push(path);
      },
    };
    const result = await runImageVariants(run, store, { limit: 4, deadline: Date.now() + 30_000 });
    expect(result).toEqual({ made: 1, none: 2, failed: 1 });
    expect(put).toEqual(["a/brand/ok.w320.webp", "a/brand/ok.w700.webp"]);
    const saves = queries.filter((q) => q.includes("image_variants_save"));
    expect(saves).toHaveLength(3);
    expect(saves[0]).toContain("{320,700}");
    expect(saves[1]).toContain("{}");
  });

  it("reads a page's copies (driver arrays or Postgres text)", async () => {
    const tx = { execute: async () => [{ path: "a/x.png", width: 800, height: 400, variants: "{320,640,800}" }, { path: "a/y.png", width: 10, height: 10, variants: [] }] };
    expect(await pageImageVariants(tx as never, "p")).toEqual({ "a/x.png": { width: 800, height: 400, variants: [320, 640, 800] } });
  });
});

describe("website pages use the stored copies", () => {
  it("the hero gets a srcset of its copies and a matching preload in <head>", () => {
    const out = speedUpHtml(`<html><head><title>x</title></head><body><img src="${storage}media/${PATH}"><img src="${storage}media/other.png"></body></html>`, { storage, images });
    expect(out).toContain('srcset="/_img/media/acc-1/brand/hero.w320.webp 320w, /_img/media/acc-1/brand/hero.w640.webp 640w');
    expect(out).toContain("hero.w1920.webp 1920w");
    expect(out).toMatch(/<head><link rel="preload" as="image" imagesrcset="\/_img\/media\/acc-1\/brand\/hero\.w320\.webp 320w[^"]*" imagesizes="100vw" fetchpriority="high">/);
    // An image without copies keeps /api/thumb.
    expect(out).toContain("/api/thumb?w=640&amp;src=");
  });

  it("a hero with a known width only lists copies up to twice that width", () => {
    const out = speedUpHtml(`<body><img src="${storage}media/${PATH}" width="300"></body>`, { storage, images });
    expect(out).toContain('srcset="/_img/media/acc-1/brand/hero.w320.webp 320w, /_img/media/acc-1/brand/hero.w640.webp 640w" sizes="(max-width: 300px) 100vw, 300px"');
  });

  it("a logo lists its copies up to twice its width, so each screen takes the smallest sharp enough", () => {
    const out = speedUpHtml(`<body><img class="logo" width="150" src="${storage}media/${PATH}"></body>`, { storage, images });
    expect(out).toContain('<img srcset="/_img/media/acc-1/brand/hero.w320.webp 320w" sizes="150px" fetchpriority="high" class="logo"');
    // lp.getpaidclients.in's logo (168 px, copies at 320 and 480): a 1.75x phone needs 294 px and takes the 320 copy.
    const logo = speedUpHtml(`<body><img class="site-logo" src="${storage}media/acc-1/other/logo.webp" width="168" height="44"></body>`, { storage, images: { "acc-1/other/logo.webp": { width: 500, height: 131, variants: [320, 480] } } });
    expect(logo).toContain('<img srcset="/_img/media/acc-1/other/logo.w320.webp 320w, /_img/media/acc-1/other/logo.w480.webp 480w" sizes="168px" fetchpriority="high" class="site-logo"');
  });

  it("background images use copies, and warming asks for them", () => {
    const css = `.hero{background:url(${storage}media/${PATH}) center/cover}`;
    const out = cssImages(css, storage, images);
    expect(out).toContain('image-set(url("/_img/media/acc-1/brand/hero.w960.webp") 1x,url("/_img/media/acc-1/brand/hero.w1920.webp") 2x)');
    expect(out).toContain('url("/_img/media/acc-1/brand/hero.w640.webp") 1x');
    expect(firstScreenAssets(`<style>${out}</style>`)).toContain("/_img/media/acc-1/brand/hero.w960.webp");
  });

  it("no preload when the hero has no resized copies", () => {
    expect(speedUpHtml(`<head></head><body><img src="/hero.jpg"></body>`)).not.toContain("preload");
  });
});
