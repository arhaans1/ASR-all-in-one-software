import { describe, expect, it } from "vitest";
import { embedHero, heroToEmbed, speedUpHtml } from "../src";

const STORAGE = "https://proj.supabase.test/storage/v1/object/public/";
const ACC = "9616a0ab-dee7-4fc5-ab0a-eb29ac2af6c9";
const DATA = "data:image/webp;base64,UklGRhAAAABXRUJQVlA4IAQAAAAvAAAA";

describe("main image inside the page (docs/FUNNELS.md \"Speed\")", () => {
  it("embeds a small hero's only copy and drops its preload (lp.getpaidclients.in)", () => {
    const path = `${ACC}/other/hero.webp`;
    const page = `<html><head><title>x</title></head><body><img src="${STORAGE}media/${ACC}/other/logo.png" class="logo" width="120"><h1>Hi</h1><img src="${STORAGE}media/${path}" width="330" alt="Coach"><p>text</p></body></html>`;
    const fast = speedUpHtml(page, { storage: STORAGE, images: { [path]: { width: 330, height: 440, variants: [330] } } });
    expect(fast).toContain('<link rel="preload" as="image" imagesrcset="/_img/media/');
    const hero = heroToEmbed(fast);
    expect(hero).toMatchObject({ path: `${ACC}/other/hero.w330.webp`, width: 330 });
    const out = embedHero(fast, hero!, DATA);
    expect(out).toContain(`<img srcset="${DATA} 330w" sizes="(max-width: 330px) 100vw, 330px" fetchpriority="high"`);
    // Every screen uses the embedded copy, so nothing is preloaded for it.
    expect(out).not.toMatch(/rel="preload" as="image"/);
    // The rest of the page is as it was.
    expect(out.replace(`${DATA} 330w`, "/_img/media/" + `${ACC}/other/hero.w330.webp 330w`).replace(/<link rel="preload" as="image"[^>]*>/, "")).toBe(fast.replace(/<link rel="preload" as="image"[^>]*>/, ""));
  });

  it("picks the copy a phone loads (412 px at 2x) and keeps bigger ones, preloaded only on wide screens", () => {
    const html = `<head><link rel="preload" as="image" imagesrcset="/_img/media/a/b/c.w320.webp 320w, /_img/media/a/b/c.w640.webp 640w, /_img/media/a/b/c.w960.webp 960w, /_img/media/a/b/c.w1280.webp 1280w" imagesizes="(max-width: 1152px) 100vw, 1152px" fetchpriority="high"></head><body><img src="x" srcSet="/_img/media/a/b/c.w320.webp 320w, /_img/media/a/b/c.w640.webp 640w, /_img/media/a/b/c.w960.webp 960w, /_img/media/a/b/c.w1280.webp 1280w" sizes="(max-width: 1152px) 100vw, 1152px" fetchPriority="high"></body>`;
    const hero = heroToEmbed(html)!;
    expect(hero).toMatchObject({ path: "a/b/c.w960.webp", width: 960 });
    const out = embedHero(html, hero, DATA);
    expect(out).toContain(`<img src="x" srcset="${DATA} 960w, /_img/media/a/b/c.w1280.webp 1280w" sizes="(max-width: 1152px) 100vw, 1152px" fetchPriority="high">`);
    expect(out).toContain('<link rel="preload" as="image" imagesrcset="/_img/media/a/b/c.w1280.webp 1280w" imagesizes="(max-width: 1152px) 100vw, 1152px" media="(min-width: 961px)" fetchpriority="high">');
  });

  it("uses the image's own width when it's smaller than a phone needs", () => {
    const html = '<body><img srcset="/_img/media/a/b/c.w320.webp 320w, /_img/media/a/b/c.w600.webp 600w" sizes="100vw" fetchpriority="high"></body>';
    expect(heroToEmbed(html)).toMatchObject({ path: "a/b/c.w600.webp", width: 600 });
  });

  it("skips the logo's 1x / 2x set and finds the hero after it", () => {
    const html = '<body><img fetchpriority="high" class="logo" srcset="/_img/media/a/l.w320.webp 1x, /_img/media/a/l.w640.webp 2x"><img srcset="/_img/media/a/h.w640.webp 640w" sizes="(max-width: 300px) 100vw, 300px" fetchpriority="high"></body>';
    expect(heroToEmbed(html)).toMatchObject({ path: "a/h.w640.webp", width: 640 });
  });

  it("leaves pages alone without a stored copy to embed", () => {
    const none = [
      // No high-priority image.
      '<body><img srcset="/_img/media/a/h.w640.webp 640w" sizes="100vw"></body>',
      // The phone's copy is made on demand (/api/thumb), not stored.
      '<body><img srcset="/api/thumb?w=640&amp;src=x 640w, /api/thumb?w=960&amp;src=x 960w" sizes="100vw" fetchpriority="high"></body>',
      // Someone else's site, or not a copy name.
      '<body><img srcset="https://cdn.example.com/h.w960.webp 960w" sizes="100vw" fetchpriority="high"></body>',
      '<body><img srcset="/_img/media/a/../h.w960.webp 960w" sizes="100vw" fetchpriority="high"></body>',
      '<body><img srcset="/_img/media/a/h.webp 960w" sizes="100vw" fetchpriority="high"></body>',
      // A copy whose name doesn't match its width, or sizes we can't read.
      '<body><img srcset="/_img/media/a/h.w640.webp 960w" sizes="100vw" fetchpriority="high"></body>',
      '<body><img srcset="/_img/media/a/h.w960.webp 960w" sizes="calc(100vw - 2rem)" fetchpriority="high"></body>',
      // Only inside <noscript>.
      '<body><noscript><img srcset="/_img/media/a/h.w960.webp 960w" fetchpriority="high"></noscript></body>',
    ];
    for (const html of none) expect(heroToEmbed(html), html).toBeNull();
  });

  it("embeds only WebP data and only into the image it found", () => {
    const html = '<body><img srcset="/_img/media/a/h.w320.webp 320w" sizes="(max-width: 300px) 100vw, 300px" fetchpriority="high"></body>';
    const hero = heroToEmbed(html)!;
    expect(embedHero(html, hero, "data:image/svg+xml;base64,PHN2Zz4=")).toBe(html);
    expect(embedHero(html, hero, `${DATA}" onerror="alert(1)`)).toBe(html);
    expect(embedHero(`<p>changed</p>${html}`, hero, DATA)).toBe(`<p>changed</p>${html}`);
    expect(embedHero(html, hero, DATA)).toContain(`srcset="${DATA} 320w"`);
  });
});
