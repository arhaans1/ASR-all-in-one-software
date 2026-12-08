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
    expect(out).toContain('<img src="/b.jpg">');
    const named = speedUpHtml(`<body><img class="site-logo" src="/l.webp"><img src="/hero.webp" alt="Founder"></body>`);
    expect(named).toContain('<img class="site-logo" src="/l.webp">');
    expect(named).toContain('<img fetchpriority="high" src="/hero.webp"');
    const lazy = `<body><img loading="lazy" src="/hero.jpg"></body>`;
    expect(speedUpHtml(lazy)).toBe(lazy);
    const own = `<body><img src="/a.jpg"><img fetchpriority="high" src="/hero.jpg"></body>`;
    expect(speedUpHtml(own)).toBe(own);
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
