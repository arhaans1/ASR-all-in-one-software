import { describe, expect, it } from "vitest";
import { cssImages, endlessAnimations, firstScreenAssets, minifyCss, speedUpHtml } from "../src/html-speed";

const storage = "https://p.supabase.co/storage/v1/object/public/";

describe("minifyCss", () => {
  it("drops comments and extra whitespace but keeps strings", () => {
    expect(minifyCss("/* top */\n.a > .b ,\n .c {\n  color : red ;\n  content: '  a  /* b */ ';\n}\n")).toBe(".a>.b,.c{color : red;content: '  a  /* b */ '}");
    expect(minifyCss("@media (max-width: 640px) {\n  .x { margin: 0 auto }\n}")).toBe("@media (max-width: 640px){.x{margin: 0 auto}}");
  });
});

describe("cssImages", () => {
  it("adds resized WebP copies after a rule with a storage background, keeping the original", () => {
    const css = `.hero{color:#fff;background:url('${storage}media/a/collage.jpg') center/cover}.b{background:url(https://x.com/y.jpg)}`;
    const out = cssImages(css, storage);
    expect(out.startsWith(css.slice(0, css.indexOf(".b{")))).toBe(true);
    const enc = encodeURIComponent(`${storage}media/a/collage.jpg`);
    expect(out).toContain(`@supports (background-image:image-set(url("data:,") 1x)){.hero{background:image-set(url("/api/thumb?w=960&src=${enc}") 1x,url("/api/thumb?w=1920&src=${enc}") 2x) center/cover}`);
    expect(out).toContain(`@media (max-width:640px){.hero{background:image-set(url("/api/thumb?w=640&src=${enc}") 1x,url("/api/thumb?w=960&src=${enc}") 2x) center/cover}}}`);
    // The plain rule after it stays where it was, and other hosts aren't touched.
    expect(out.endsWith(".b{background:url(https://x.com/y.jpg)}")).toBe(true);
  });

  it("leaves rules in @media, other buckets and other file kinds alone", () => {
    const css = `@media (min-width:1px){.a{background:url(${storage}media/a.jpg)}}.b{background:url(${storage}library/b.jpg)}.c{background:url(${storage}media/c.gif)}`;
    expect(cssImages(css, storage)).toBe(css);
    expect(cssImages(css)).toBe(css);
  });
});

describe("endless animations", () => {
  it("finds the rules that animate forever, not keyframes or animation: none", () => {
    const css = ".btn:after{animation:shine 3s infinite}.cta{animation-name:spin;animation-iteration-count:infinite}.once{animation:fade 1s}.off{animation:none}@keyframes shine{0%{left:-50%}to{left:150%}}html{animation:x 1s infinite}";
    expect(endlessAnimations(css)).toEqual([".btn:after", ".cta", "html"]);
  });

  it("holds them still until the page is idle", () => {
    const out = speedUpHtml("<html><head><style>.btn{animation:pulse 2s infinite}</style></head><body></body></html>");
    expect(out).toContain("<style>html:not([data-asr-live]) .btn{animation-play-state:paused!important}</style>");
    expect(out).toContain('setAttribute("data-asr-live","")');
    expect(out).toContain("w.requestIdleCallback(go,{timeout:2000})");
  });
});

describe("content-visibility on long pages", () => {
  const page = (extra = "") =>
    `<html><head><style>.bar{position:fixed;bottom:0}</style></head><body><section>A</section><section>B</section><section>C<div class="bar">x</div></section><section${extra}>D</section><footer>F</footer></body></html>`;

  it("marks sections after the first and the footer, but not one holding a fixed element", () => {
    const out = speedUpHtml(page());
    expect(out).toContain("[data-asr-cv]{content-visibility:auto;contain-intrinsic-size:auto 900px}");
    expect(out).toContain("<section>A</section><section data-asr-cv>B</section><section>C");
    expect(out).toContain("<section data-asr-cv>D</section><footer data-asr-cv>F</footer>");
  });

  it("respects the page's opt-out and pages that use it themselves, and skips short pages", () => {
    expect(speedUpHtml(page(' data-asr-cv="off"'))).toContain('<section data-asr-cv="off">D</section>');
    const own = `<html><head><style>.s{content-visibility:auto}</style></head><body><section>A</section><section>B</section><section>C</section></body></html>`;
    expect(speedUpHtml(own)).not.toContain("data-asr-cv");
    expect(speedUpHtml("<body><section>A</section><section>B</section></body>")).not.toContain("data-asr-cv");
    // Nested sections are not marked on their own.
    expect(speedUpHtml("<body><section>A</section><section>B<section>in</section></section><section>C</section></body>")).toContain("<section data-asr-cv>B<section>in</section></section>");
  });
});

describe("logo", () => {
  it("gets sharp-screen copies when its width is known", () => {
    const src = `${storage}media/a/logo.png`;
    const out = speedUpHtml(`<body><img class="logo" width="150" src="${src}"><img src="${storage}media/a/hero.jpg"></body>`, { storage });
    const enc = encodeURIComponent(src);
    expect(out).toContain(`<img srcset="/api/thumb?w=320&amp;src=${enc} 1x" fetchpriority="high" class="logo"`);
    const wide = speedUpHtml(`<body><img class="logo" width="200" src="${src}"></body>`, { storage });
    expect(wide).toContain(`srcset="/api/thumb?w=320&amp;src=${enc} 1x, /api/thumb?w=640&amp;src=${enc} 2x"`);
    expect(out).toMatch(/<img srcset="[^"]+" sizes="100vw" fetchpriority="high" src="[^"]+hero\.jpg">/);
  });
});

describe("firstScreenAssets", () => {
  it("lists this site's font and image copies a page shows first", () => {
    const html = `<head><link rel="preload" as="font" href="/api/font?u=%2Fs%2Fa.woff2" crossorigin><link rel="preload" as="font" href="/_font/l/k/1/v2" crossorigin><link rel="preload" as="image" href="https://x.com/a.jpg"><style>.h{background:image-set(url("/api/thumb?w=960&src=a") 1x,url("/api/thumb?w=1920&src=a") 2x)}</style></head><body><img srcset="/api/thumb?w=640&amp;src=b 640w, /api/thumb?w=960&amp;src=b 960w" fetchpriority="high" src="b"><img srcset="/api/thumb?w=640&amp;src=c 640w" loading="lazy"></body>`;
    expect(firstScreenAssets(html)).toEqual(["/api/font?u=%2Fs%2Fa.woff2", "/_font/l/k/1/v2", "/api/thumb?w=640&src=b", "/api/thumb?w=960&src=b", "/api/thumb?w=960&src=a", "/api/thumb?w=1920&src=a"]);
    expect(firstScreenAssets(html, 2)).toHaveLength(2);
    expect(firstScreenAssets("")).toEqual([]);
  });
});
