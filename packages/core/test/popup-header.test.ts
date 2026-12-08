import { describe, expect, it } from "vitest";
import {
  cleanPopupImage,
  DEFAULT_FORM_SETTINGS,
  formatPopupPrice,
  formSettingsSchema,
  formsScript,
  layerPopupHeader,
  mergePopupHeader,
  pageContentSchema,
  popupHeaderInputSchema,
  popupHeaderLines,
  popupHeaderSchema,
} from "../src";

describe("pop-up header: what can be stored", () => {
  it("accepts a title, an https image, a kicker, a price and an offer line; rejects other images and unknown keys", () => {
    expect(popupHeaderInputSchema.parse({ title: "  Hair  Growth Blueprint ", image: "https://cdn.example.test/b.png", price: "1999" })).toEqual({ title: "Hair Growth Blueprint", image: "https://cdn.example.test/b.png", price: "1999" });
    expect(popupHeaderInputSchema.safeParse({ image: "javascript:alert(1)" }).success).toBe(false);
    expect(popupHeaderInputSchema.safeParse({ image: "http://cdn.example.test/b.png" }).success).toBe(false);
    expect(popupHeaderInputSchema.safeParse({ title: "x".repeat(121) }).success).toBe(false);
    expect(popupHeaderInputSchema.safeParse({ colour: "#fff" }).success).toBe(false);
    expect(cleanPopupImage('https://x.test/a.png"onload="x')).toBeNull();
  });

  it("a bad stored value is dropped, old forms get an empty header, and merging clears with null", () => {
    expect(popupHeaderSchema.parse({ title: 5, image: "data:image/png;base64,AAA", price: "999" })).toEqual({ price: "999" });
    expect(formSettingsSchema.parse({ ...DEFAULT_FORM_SETTINGS, popup: undefined }).popup).toEqual({});
    const next = mergePopupHeader({ title: "Old", price: "999", image: "https://x.test/a.png" }, { title: "New", price: null, image: "", kicker: "", junk: 1 });
    expect(next).toEqual({ title: "New", kicker: "" });
  });

  it("a page's popup takes the extra header fields; a non-https image is refused", () => {
    const base = { theme: { colors: {} }, seo: {}, sections: [] };
    const ok = pageContentSchema.safeParse({ ...base, popup: { formId: "f", heading: "T", subheading: null, image: "https://x.test/a.png", kicker: null, price: "1999", offer: null } });
    const bad = pageContentSchema.safeParse({ ...base, popup: { formId: "f", heading: "T", subheading: null, image: "javascript:1" } });
    // Only the popup is under test here: compare the issues on its path.
    const popupIssues = (r: typeof ok) => (r.success ? [] : r.error.issues.filter((i) => i.path[0] === "popup"));
    expect(popupIssues(ok)).toEqual([]);
    expect(popupIssues(bad).map((i) => i.message)).toContain("Use an https:// image link");
  });
});

describe("pop-up header: what shows", () => {
  it("title, image, the default kicker, then Get <title> for ₹<price>", () => {
    expect(formatPopupPrice("1999")).toBe("₹1,999");
    expect(formatPopupPrice("125000")).toBe("₹1,25,000");
    expect(formatPopupPrice("₹2,999")).toBe("₹2,999");
    expect(formatPopupPrice("Rs. 499 only")).toBe("Rs. 499 only");
    expect(popupHeaderLines({ title: "Hair Growth Blueprint", image: "https://x.test/b.png", price: "1999" })).toEqual({
      title: "Hair Growth Blueprint",
      image: "https://x.test/b.png",
      kicker: "Take your next step",
      offer: "Get Hair Growth Blueprint for ₹1,999",
    });
    expect(popupHeaderLines({ title: "T", price: "1999", kicker: "", offer: "Join today for ₹1,999" })).toEqual({ title: "T", image: null, kicker: null, offer: "Join today for ₹1,999" });
    // Only a title (old page popups): just the title, no kicker.
    expect(popupHeaderLines({ title: "Reserve your spot" })).toEqual({ title: "Reserve your spot", image: null, kicker: null, offer: null });
    expect(popupHeaderLines({})).toBeNull();
  });

  it("the button wins over the page, the page over the form, field by field", () => {
    const h = layerPopupHeader({ title: "From button", price: "" }, { title: "From page", image: "https://x.test/p.png" }, { price: "999", kicker: "" });
    expect(h).toEqual({ title: "From button", image: "https://x.test/p.png", price: "999", kicker: "" });
  });
});

describe("the forms script draws the same header", () => {
  const js = formsScript("https://crm.example.test");
  const src = js.slice(js.indexOf("function sx("), js.indexOf("function hattrs("));
  const lines = new Function("location", `${src}; return hlines;`)({ href: "https://page.example.test/sales", protocol: "https:" }) as (h: Record<string, string>) => unknown;
  const cases: Record<string, string>[] = [
    { title: "Hair Growth Blueprint", image: "https://x.test/b.png", price: "1999" },
    { title: "T", price: "125000", kicker: "" },
    { title: "T", offer: "Join now", kicker: "Last step" },
    { image: "https://x.test/b.png" },
    { price: "Rs. 499" },
    { title: "Only a title" },
    { image: "javascript:alert(1)" },
    {},
  ];
  it.each(cases)("%o", (h) => {
    const core = popupHeaderLines(popupHeaderSchema.parse(h));
    const fromScript = lines(h) as { title: string; image: string; kicker: string; offer: string } | null;
    const norm = (l: typeof fromScript) => l && { title: l.title || null, image: l.image || null, kicker: l.kicker || null, offer: l.offer || null };
    expect(norm(fromScript)).toEqual(core);
  });

  it("reads the data-asr-popup-* attributes, lets the frame fill in the form's header, and shrinks the image to fit", () => {
    expect(js).toContain("a('data-asr-popup-'+HK[i])");
    expect(js).toContain("fr.h=hmerge(fr.given,null)");
    expect(js).toContain("var h=hmerge(fr.given||{},m.popup)");
    expect(js).toContain("i.style.maxHeight=Math.max(48,Math.min(220,room))+'px'");
  });
});

describe("the forms script loads the header's font without Google", () => {
  const js = formsScript("https://crm.example.test");
  const src = js.slice(js.indexOf("function webfont("), js.indexOf("function hset("));
  const HREF = "https://fonts.googleapis.com/css2?family=DM+Sans:wght@400;500;600;700&display=swap";
  type Face = { family: string; style: string; status: string };
  const run = (pageFaces: Face[]) => {
    const links: { rel: string; href: string }[] = [];
    const d = {
      fonts: { forEach: (cb: (f: Face) => void) => pageFaces.forEach(cb) },
      createElement: () => ({ rel: "", href: "" }),
      head: { appendChild: (l: { rel: string; href: string }) => links.push(l) },
    };
    const webfont = new Function("d", "O", "HK", "fonts", `${src}; return webfont;`)(d, "https://crm.example.test", ["title", "image", "kicker", "price", "offer"], {}) as (h: unknown, fr: object) => string;
    return { links, webfont };
  };

  it("parses", () => {
    expect(() => new Function(js)).not.toThrow();
  });

  it("uses the page's own copy when the page has the family upright and loaded (or loading): nothing more is fetched", () => {
    for (const status of ["loaded", "loading"]) {
      const { links, webfont } = run([{ family: '"DM Sans"', style: "normal", status }, { family: "DM Sans", style: "italic", status: "unloaded" }]);
      expect(webfont(HREF, { h: { title: "Café" } })).toBe("");
      expect(links).toEqual([]);
    }
  });

  it("otherwise loads one subset from this site, with the header's non-Latin characters, once", () => {
    const { links, webfont } = run([{ family: "Inter", style: "normal", status: "loaded" }]);
    const fr = { h: { title: "Café Ñ", image: "https://x.test/é.png", offer: "Get it for ₹499" } };
    expect(webfont(HREF, fr)).toBe("");
    expect(webfont(HREF, fr)).toBe("");
    expect(links).toHaveLength(1);
    expect(links[0]!.rel).toBe("stylesheet");
    expect(links[0]!.href).toBe(`https://crm.example.test/api/font/css?h=${encodeURIComponent(HREF)}&t=${encodeURIComponent("Ñé₹")}`);
    expect(js).not.toContain("lk.href=m.fontHref");
  });

  it("gives its own name to a copy of a family the page has only in other styles (or not loaded), so the page's text never switches", () => {
    const fraunces = "https://fonts.googleapis.com/css2?family=Fraunces:wght@400;500;600;700&display=swap";
    const { links, webfont } = run([{ family: "Fraunces", style: "italic", status: "loaded" }, { family: "DM Sans", style: "normal", status: "unloaded" }]);
    expect(webfont(fraunces, { h: {} })).toBe('"Fraunces asr"');
    expect(webfont(fraunces, { h: {} })).toBe('"Fraunces asr"');
    expect(webfont(HREF, { h: {} })).toBe('"DM Sans asr"');
    expect(links.map((l) => l.href)).toEqual([`https://crm.example.test/api/font/css?h=${encodeURIComponent(fraunces)}&as=1`, `https://crm.example.test/api/font/css?h=${encodeURIComponent(HREF)}&as=1`]);
  });

  it("ignores anything that isn't a Google Fonts stylesheet", () => {
    const { links, webfont } = run([]);
    for (const h of [null, "", "https://evil.test/a.css", "https://fonts.googleapis.com/css2?family=A\"<x"]) expect(webfont(h, { h: {} })).toBe("");
    expect(links).toEqual([]);
  });

  it("swaps that name in for the family in the header's font stacks (the page's own family stays out of them)", () => {
    const fswap = new Function(`${js.slice(js.indexOf("function fswap("), js.indexOf("function hset("))}; return fswap;`)() as (stack: string, alias: string) => string;
    expect(fswap('"Fraunces", serif', '"Fraunces asr"')).toBe('"Fraunces asr", serif');
    expect(fswap("Fraunces, serif", '"Fraunces asr"')).toBe('"Fraunces asr", serif');
    expect(fswap('"DM Sans", sans-serif', "")).toBe('"DM Sans", sans-serif');
    expect(js).toContain("fr.box.style.fontFamily=fswap(m.font,fa)");
    expect(js).toContain("?fswap(m.headingFont,ha):''");
  });

  it("keeps the page's h2 / p rules (italic, capitals) off the header", () => {
    expect(js).toContain("add('h2',L.title,'margin:0 30px 8px;font-family:inherit;font-style:normal;");
    expect(js).toContain("add('p',L.kicker,'margin:4px 0 2px;font-family:inherit;font-style:normal;");
    expect(js).toContain("add('p',L.offer,'margin:0;font-family:inherit;font-style:normal;");
  });
});
