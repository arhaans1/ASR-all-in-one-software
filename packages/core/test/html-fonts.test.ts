import { describe, expect, it, vi } from "vitest";
import { fontProxyPath, gstaticFontUrl, LATIN_LETTERS, pageCharacters, selfHostPageFonts, selfHostedFonts } from "../src/html-fonts";

const SHEET = (family: string, style = "normal", file = "abc") => `/* latin */
@font-face {
  font-family: '${family}';
  font-style: ${style};
  font-weight: 100 1000;
  font-display: swap;
  src: url(https://fonts.gstatic.com/l/font?kit=${file}&skey=1&v=v15) format('woff2');
}
`;

const googleFetcher = (sheet: (url: string) => string | null) =>
  vi.fn(async (url: string) => {
    const css = sheet(url);
    return css === null ? new Response("no", { status: 500 }) : new Response(css, { headers: { "content-type": "text/css" } });
  });

describe("pageCharacters", () => {
  it("covers visible text, field text and CSS content, but not scripts or styles", () => {
    const html = `<html><head><title>Zq</title><style>.a:after{content:"\\2713 "}</style></head><body><h1>Hé&amp;llo&nbsp;&#8377;</h1><input placeholder="Email"><script>var xyzKWV=1</script><!-- Ö --></body></html>`;
    const chars = pageCharacters(html);
    for (const ch of "Héllo₹Email✓0123456789") expect(chars).toContain(ch);
    for (const ch of "ZKWVÖ") expect(chars).not.toContain(ch);
    // Same page, same answer.
    expect(pageCharacters(html)).toBe(chars);
    expect(pageCharacters("<body>😀a</body>")).not.toContain("😀");
  });
});

describe("font addresses", () => {
  it("only proxies Google's font files", () => {
    // Regular files and subset kits: their own path, served by the CDN from Google (next.config.ts fontRewrites).
    expect(fontProxyPath("https://fonts.gstatic.com/s/dmsans/v15/abc-_x.woff2")).toBe("/_font/s/dmsans/v15/abc-_x.woff2");
    expect(fontProxyPath("https://fonts.gstatic.com/l/font?kit=a-B_1&skey=c491285d6722e4fa&v=v21")).toBe("/_font/l/a-B_1/c491285d6722e4fa/v21");
    // Anything else Google may answer keeps /api/font.
    expect(fontProxyPath("https://fonts.gstatic.com/l/font?kit=a&skey=b&v=v1&x=1")).toBe(`/api/font?u=${encodeURIComponent("/l/font?kit=a&skey=b&v=v1&x=1")}`);
    expect(fontProxyPath("https://fonts.gstatic.com/l/font?kit=a&skey=zz&v=v1")).toBe(`/api/font?u=${encodeURIComponent("/l/font?kit=a&skey=zz&v=v1")}`);
    expect(fontProxyPath("https://evil.com/s/a/v1/b.woff2")).toBeNull();
    expect(fontProxyPath("http://fonts.gstatic.com/s/a/v1/b.woff2")).toBeNull();
    expect(gstaticFontUrl("/s/a/v1/../../x.woff2")).toBeNull();
    expect(gstaticFontUrl("/l/font?kit=a<b")).toBeNull();
    expect(gstaticFontUrl("//evil.com/x")).toBeNull();
    expect(gstaticFontUrl(null)).toBeNull();
    expect(gstaticFontUrl("/s/a/v1/b.woff2")).toBe("https://fonts.gstatic.com/s/a/v1/b.woff2");
  });
});

describe("selfHostedFonts", () => {
  it("asks Google for the subset with swap and rewrites files to this site (/_font)", async () => {
    const fetcher = googleFetcher((u) => (u.includes("Fraunces") ? SHEET("Fraunces", "italic", "f") : SHEET("DM Sans", "normal", "d1") + SHEET("DM Sans", "italic", "d2")));
    const out = await selfHostedFonts(["https://fonts.googleapis.com/css2?family=DM+Sans:ital,opsz,wght@0,9..40,100..1000&display=block", "https://fonts.googleapis.com/css2?family=Fraunces:ital@1"], "Hi 1", fetcher);
    expect(fetcher).toHaveBeenCalledTimes(2);
    const first = new URL(fetcher.mock.calls[0]![0]);
    expect(first.searchParams.get("display")).toBe("swap");
    expect(first.searchParams.get("text")).toBe("Hi 1");
    // The optical size axis stays as the page asked.
    expect(first.searchParams.get("family")).toBe("DM Sans:ital,opsz,wght@0,9..40,100..1000");
    expect(out!.css.match(/@font-face/g)).toHaveLength(3);
    expect(out!.css).not.toContain("gstatic");
    expect(out!.css).toContain("font-display: swap");
    expect(out!.preload).toBe("/_font/l/d1/1/v15");
  });

  it("gives up (and retries a minute later) when Google fails or points elsewhere", async () => {
    vi.useFakeTimers();
    const failing = googleFetcher(() => null);
    expect(await selfHostedFonts(["https://fonts.googleapis.com/css2?family=Fail"], "a", failing)).toBeNull();
    expect(await selfHostedFonts(["https://fonts.googleapis.com/css2?family=Fail"], "a", failing)).toBeNull();
    expect(failing).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(61_000);
    expect(await selfHostedFonts(["https://fonts.googleapis.com/css2?family=Fail"], "a", failing)).toBeNull();
    expect(failing).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
    const odd = googleFetcher(() => "@font-face{font-family:x;src:url(https://evil.com/a.woff2)}");
    expect(await selfHostedFonts(["https://fonts.googleapis.com/css2?family=Odd"], "a", odd)).toBeNull();
  });

  it("remembers a good answer", async () => {
    const fetcher = googleFetcher(() => SHEET("Once"));
    await selfHostedFonts(["https://fonts.googleapis.com/css2?family=Once"], "x", fetcher);
    await selfHostedFonts(["https://fonts.googleapis.com/css2?family=Once"], "x", fetcher);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe("selfHostPageFonts", () => {
  const css = "https://fonts.googleapis.com/css2?family=Page+One:wght@400;700";

  it("replaces Google's stylesheet links, @imports and preconnects with inline rules and a preload", async () => {
    const html = `<!doctype html><html><head><link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin><link href="${css.replace("&", "&amp;")}" rel="stylesheet"><style>@import url('https://fonts.googleapis.com/css2?family=Page+Two');body{margin:0}</style><noscript><link rel="stylesheet" href="${css}"></noscript></head><body><p>Hello</p></body></html>`;
    const fetcher = googleFetcher((u) => SHEET(u.includes("Two") ? "Page Two" : "Page One", "normal", u.includes("Two") ? "two" : "one"));
    const out = await selfHostPageFonts(html, fetcher);
    expect(out).not.toContain('rel="preconnect"');
    expect(out).not.toContain("@import");
    expect(out).toContain("body{margin:0}");
    expect(out).toMatch(/^<!doctype html><html><head><link rel="preload" as="font" type="font\/woff2" href="\/_font\/l\/one\/1\/v15" crossorigin><style data-asr-fonts>@font-face\{/);
    // Without scripts nothing changes for the page: <noscript> keeps its link.
    expect(out).toContain(`<noscript><link rel="stylesheet" href="${css}"></noscript>`);
    expect(out.match(/rel="stylesheet"/g)).toHaveLength(1);
  });

  it("adds characters a script shows later", async () => {
    const fetcher = googleFetcher(() => SHEET("Extra"));
    await selfHostPageFonts(`<head><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Extra"></head><body>Hi</body>`, fetcher, LATIN_LETTERS);
    const text = new URL(fetcher.mock.calls[0]![0]).searchParams.get("text")!;
    for (const ch of "Hiqzxj0") expect(text).toContain(ch);
  });

  it("leaves the page as it was without Google Fonts, for print styles, or when Google is down", async () => {
    const none = "<html><head><link rel=stylesheet href=/a.css></head><body>x</body></html>";
    expect(await selfHostPageFonts(none, googleFetcher(() => SHEET("X")))).toBe(none);
    const print = `<head><link rel="stylesheet" media="print" href="${css}"></head>`;
    expect(await selfHostPageFonts(print, googleFetcher(() => SHEET("X")))).toBe(print);
    const page = `<head><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Down"></head><body>x</body>`;
    expect(await selfHostPageFonts(page, googleFetcher(() => null))).toBe(page);
  });
});
