import { afterEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/font/css/route";

const HREF = "https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700&display=swap";
const call = (h: string, t?: string) => GET(new Request(`https://crm.example.test/api/font/css?h=${encodeURIComponent(h)}${t === undefined ? "" : `&t=${encodeURIComponent(t)}`}`));
const sheet = (family: string) => `@font-face {\n  font-family: '${family}';\n  font-style: normal;\n  font-weight: 100 1000;\n  font-display: swap;\n  src: url(https://fonts.gstatic.com/l/font?kit=abc&skey=1&v=v15) format('woff2');\n}\n`;

afterEach(() => vi.unstubAllGlobals());

describe("/api/font/css (the pop-up header's font, forms.js)", () => {
  it("answers the font's @font-face rules cut to basic Latin and the header's characters, with files from /api/font", async () => {
    const fetcher = vi.fn(async () => new Response(sheet("DM Sans"), { headers: { "content-type": "text/css" } }));
    vi.stubGlobal("fetch", fetcher);
    const res = await call(HREF, "é₹<");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/css");
    expect(res.headers.get("cache-control")).toContain("s-maxage=604800");
    const css = await res.text();
    expect(css).toMatch(/url\(\/(?:_font\/|api\/font\?u=)/);
    expect(css).not.toContain("fonts.gstatic.com");
    const asked = new URL(fetcher.mock.calls[0]![0] as string);
    const text = asked.searchParams.get("text")!;
    for (const ch of "AZaz09é₹") expect(text).toContain(ch);
    expect(text).not.toContain("<");
    expect(asked.searchParams.get("display")).toBe("swap");
  });

  it("renames the family with &as=1 (a page that has it only in other styles)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(sheet("Fraunces"), { headers: { "content-type": "text/css" } })));
    const res = await GET(new Request(`https://crm.example.test/api/font/css?h=${encodeURIComponent("https://fonts.googleapis.com/css2?family=Fraunces:wght@400;500;600;700&display=swap")}&as=1`));
    const css = await res.text();
    expect(css).toContain("font-family: 'Fraunces asr'");
    expect(css).not.toContain("'Fraunces'");
  });

  it("imports Google's stylesheet when Google's subset can't be had", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("nope", { status: 500 })));
    const href = "https://fonts.googleapis.com/css2?family=Fraunces:wght@400";
    const res = await call(href);
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(`@import url("${href}&display=swap");`);
    expect(res.headers.get("cache-control")).toBe("public, max-age=60, s-maxage=60");
  });

  it("refuses anything that isn't a Google Fonts stylesheet", async () => {
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    for (const h of ["", "https://evil.test/a.css", "https://fonts.googleapis.com/css2?family=A&text=abc", "https://fonts.googleapis.com/css2?family=A\");x"]) expect((await call(h)).status).toBe(404);
    expect(fetcher).not.toHaveBeenCalled();
  });
});
