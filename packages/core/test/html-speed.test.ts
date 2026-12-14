import { describe, expect, it } from "vitest";
import { speedUpHtml, swapFontUrl } from "../src/html-speed";

const FONT = "https://fonts.googleapis.com/css2?family=Inter:wght@400;700";

describe("speedUpHtml", () => {
  it("turns a Google Fonts stylesheet into a non-blocking preload with swap, and preconnects once", () => {
    const out = speedUpHtml(`<html><head><link href="${FONT}&amp;display=block" rel="stylesheet"></head><body><p>Hi</p></body></html>`);
    expect(out).not.toMatch(/<link href="https:\/\/fonts\.googleapis\.com[^>]*rel="stylesheet">/);
    expect(out).toContain(`<link rel="preload" as="style" href="${FONT}&amp;display=swap" onload="this.onload=null;this.rel='stylesheet'">`);
    expect(out).toContain(`<noscript><link rel="stylesheet" href="${FONT}&amp;display=swap"></noscript>`);
    expect(out.match(/rel="preconnect" href="https:\/\/fonts\.gstatic\.com"/g)).toHaveLength(1);
    expect(out.indexOf("preconnect")).toBeLessThan(out.indexOf("preload"));
  });

  it("moves an @import of Google Fonts out of a <style> block", () => {
    const out = speedUpHtml(`<head><style>@import url('${FONT}');\nbody{color:red}</style></head>`);
    expect(out).not.toContain("@import");
    expect(out).toContain("body{color:red}");
    expect(out).toContain(`href="${FONT}&amp;display=swap"`);
  });

  it("leaves other stylesheets, print stylesheets and <noscript> blocks alone", () => {
    const html = `<head><link rel="stylesheet" href="/site.css"><link rel="stylesheet" media="print" href="${FONT}"><noscript><link rel="stylesheet" href="${FONT}"></noscript></head>`;
    expect(speedUpHtml(html)).toBe(html);
  });

  it("gives the first big image high priority, skipping logos, and respects the page's own choice", () => {
    const out = speedUpHtml(`<body><img src="/logo.png" width="120" height="40"><img src="/hero.jpg"><img src="/b.jpg"></body>`);
    expect(out).toContain('<img src="/logo.png" width="120" height="40">');
    expect(out).toContain('<img fetchpriority="high" src="/hero.jpg">');
    expect(out).toContain('<img loading="lazy" decoding="async" src="/b.jpg">');
    const named = speedUpHtml(`<body><img class="site-logo" src="/l.webp"><img src="/hero.webp" alt="Founder"></body>`);
    // A logo near the top is on the first screen too: high priority, but it doesn't count as the hero.
    expect(named).toContain('<img fetchpriority="high" class="site-logo" src="/l.webp">');
    expect(named).toContain('<img fetchpriority="high" src="/hero.webp"');
    const lazy = `<body><img loading="lazy" src="/hero.jpg"></body>`;
    expect(speedUpHtml(lazy)).toBe(lazy);
    const own = `<body><img src="/a.jpg"><img fetchpriority="high" src="/hero.jpg"></body>`;
    expect(speedUpHtml(own)).toBe(own);
    // Below the page's own priority image, images load lazily; an explicit loading wins.
    expect(speedUpHtml(`<body><img fetchpriority="high" src="/h.jpg"><img src="/c.jpg"><img loading="eager" src="/d.jpg"></body>`)).toBe(
      `<body><img fetchpriority="high" src="/h.jpg"><img loading="lazy" decoding="async" src="/c.jpg"><img loading="eager" src="/d.jpg"></body>`,
    );
  });

  it("offers resized copies of this project's storage images and leaves other images alone", () => {
    const storage = "https://p.supabase.co/storage/v1/object/public/";
    const src = `${storage}media/acc/hero.webp`;
    const out = speedUpHtml(`<body><img src="${storage}media/hero.jpg"><img src="${src}" width="800"><img src="https://x.com/a.jpg"><img src="${storage}media/b.png" srcset="b 1x"><img class="logo" src="${storage}branding/l.png"></body>`, { storage });
    // The hero gets resized copies too, with high priority; a logo far down the page and other buckets keep their file.
    const hero = encodeURIComponent(`${storage}media/hero.jpg`);
    expect(out).toContain(`<img srcset="/api/thumb?w=640&amp;src=${hero} 640w, /api/thumb?w=960&amp;src=${hero} 960w, /api/thumb?w=1280&amp;src=${hero} 1280w, /api/thumb?w=1920&amp;src=${hero} 1920w" sizes="100vw" fetchpriority="high" src="${storage}media/hero.jpg">`);
    expect(out).toContain(`<img loading="lazy" decoding="async" class="logo" src="${storage}branding/l.png">`);
    const enc = encodeURIComponent(src);
    // Shown 800px wide: copies up to twice that.
    expect(out).toContain(`srcset="/api/thumb?w=320&amp;src=${enc} 320w, /api/thumb?w=640&amp;src=${enc} 640w, /api/thumb?w=960&amp;src=${enc} 960w, /api/thumb?w=1280&amp;src=${enc} 1280w, /api/thumb?w=1920&amp;src=${enc} 1920w"`);
    expect(out).toContain('sizes="(max-width: 800px) 100vw, 800px"');
    expect(out).toContain('<img loading="lazy" decoding="async" src="https://x.com/a.jpg">');
    expect(out).toContain(`<img loading="lazy" decoding="async" src="${storage}media/b.png" srcset="b 1x">`);
    // Other buckets (private ones, docs) and other file kinds are not resized.
    expect(speedUpHtml(`<body><img src="/h.jpg"><img src="${storage}library/a.jpg"><img src="${storage}media/a.gif"></body>`, { storage })).not.toContain("srcset");
    expect(speedUpHtml(`<body><img src="/h.jpg"><img src="${src}"></body>`)).not.toContain("srcset");
  });

  it("offers /api/thumb copies of R2 images too (r2.dev or a custom domain), in <img> and in styles", () => {
    const storage = "https://p.supabase.co/storage/v1/object/public/";
    for (const r2 of ["https://pub-abc123.r2.dev", "https://files.example.com/"]) {
      const base = r2.replace(/\/+$/, "");
      const hero = `${base}/acc/media/hero%20shot.jpg`;
      const enc = encodeURIComponent(hero);
      const out = speedUpHtml(`<body><img src="${hero}" width="400"><img src="${base}/acc/media/anim.gif"><img src="https://other.r2.dev/acc/a.jpg"></body>`, { storage, r2 });
      expect(out).toContain(`srcset="/api/thumb?w=320&amp;src=${enc} 320w, /api/thumb?w=640&amp;src=${enc} 640w, /api/thumb?w=960&amp;src=${enc} 960w"`);
      expect(out).toContain('sizes="(max-width: 400px) 100vw, 400px"');
      // The hero is preloaded with the same copies; GIFs and other hosts keep their file.
      expect(out).toContain(`<link rel="preload" as="image" imagesrcset="/api/thumb?w=320&amp;src=${enc} 320w`);
      expect(out.match(/ srcset=/g)).toHaveLength(1);
      expect(out).toContain(`<img loading="lazy" decoding="async" src="${base}/acc/media/anim.gif">`);
      expect(out).toContain('<img loading="lazy" decoding="async" src="https://other.r2.dev/acc/a.jpg">');
      // A background image in the page's styles gets resized copies with image-set().
      const css = speedUpHtml(`<head><style>.hero{background-image:url('${hero}')}</style></head><body></body>`, { storage, r2 });
      expect(css).toContain(`image-set(url("/api/thumb?w=960&src=${enc}") 1x,url("/api/thumb?w=1920&src=${enc}") 2x)`);
    }
    // Without R2 set up, R2 addresses are left alone.
    expect(speedUpHtml(`<body><img src="https://pub-abc123.r2.dev/acc/a.jpg"></body>`, { storage })).not.toContain("srcset");
  });

  it("changes nothing on a page without fonts or images", () => {
    const html = "<!doctype html><html><head><title>x</title></head><body><h1>Hello</h1></body></html>";
    expect(speedUpHtml(html)).toBe(html);
  });

  it("swapFontUrl adds or replaces display", () => {
    expect(swapFontUrl(FONT)).toBe(`${FONT}&display=swap`);
    expect(swapFontUrl(`${FONT}&display=optional`)).toBe(`${FONT}&display=swap`);
  });
});
