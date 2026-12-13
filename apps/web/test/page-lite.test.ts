import { afterEach, describe, expect, it, vi } from "vitest";

process.env.APP_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");
vi.mock("server-only", () => ({}));
vi.mock("@asr/db", async (importOriginal) => ({ ...(await importOriginal<typeof import("@asr/db")>()), getDatabase: () => null, withAnon: async () => null, withService: async () => null }));
const pageForms = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock("@/lib/page-forms", () => ({ loadPageForms: async () => pageForms.value, loadPageCalendars: async () => ({}), loadPageReviews: async () => null }));
const siteChrome = vi.hoisted(() => ({ value: null as unknown, calls: [] as unknown[][] }));
vi.mock("@/components/site-chrome", () => ({ loadSiteChrome: async (...args: unknown[]) => (siteChrome.calls.push(args), siteChrome.value) }));

const { isLightPage, litePageDocument } = await import("@/lib/page-lite-document");
const { PAGE_LITE_CSS, PAGE_LITE_SCRIPT, PAGE_LITE_SIZES } = await import("@/page-lite/generated");

const theme = { primaryColor: "#b2f64d", style: "light", font: "sans", headingFont: "DM Sans", bodyFont: "DM Sans" };
const page = (sections: unknown[], extra: Record<string, unknown> = {}) =>
  ({
    id: "8779f2dc-8ffe-4ccb-a6db-1860862615ab",
    title: "Watch",
    businessName: "Biz <Co>",
    content: { theme, seo: { title: "Paid VSL </title>", description: "Book a call" }, sections, popup: null, ...extra },
  }) as never;
const text = [
  { type: "text", heading: "Your call is booked.", body: "1. [Prep step 1]", id: "cd5da8d6" },
  { type: "text", heading: "Before the call", body: "Bring notes", id: "d82ea6e0" },
];

afterEach(() => {
  vi.unstubAllGlobals();
  pageForms.value = {};
  siteChrome.value = null;
  siteChrome.calls = [];
});

describe("light section pages (docs/FUNNELS.md \"Speed\")", () => {
  it("stays within the size budget", () => {
    // The page script and what it imports up front, gzipped; the stylesheet is inline.
    expect(PAGE_LITE_SIZES.jsGzip + PAGE_LITE_SIZES.upFrontGzip).toBeLessThan(60 * 1024);
    expect(PAGE_LITE_SIZES.cssGzip).toBeLessThan(14 * 1024);
    expect(PAGE_LITE_SCRIPT).toMatch(/^\/_asr\/page\/page-lite\.[A-Z0-9]+\.js$/i);
  });

  it("is every built page without an Order form section", () => {
    expect(isLightPage({ sections: text })).toBe(true);
    expect(isLightPage({ sections: [...text, { type: "checkout" }] })).toBe(false);
    expect(isLightPage({ html: "<p>x</p>", sections: [] })).toBe(false);
  });

  it("renders one document: sections, inline styles, self-hosted fonts, tracker and the page script", async () => {
    const google = vi.fn(async (url: string) => {
      const family = new URL(url).searchParams.get("family")!.split(":")[0]!;
      return new Response(`@font-face {\n  font-family: '${family}';\n  font-style: normal;\n  src: url(https://fonts.gstatic.com/l/font?kit=${family.length}&v=v1) format('woff2');\n}\n`);
    });
    vi.stubGlobal("fetch", google);
    const doc = await litePageDocument({ subAccountId: "9616a0ab-dee7-4fc5-ab0a-eb29ac2af6c9", page: page(text), clientDomain: false, cached: true });
    expect(doc.startsWith('<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">')).toBe(true);
    expect(doc).toContain("<title>Paid VSL &lt;/title&gt;</title>");
    expect(doc).toContain('<meta name="description" content="Book a call">');
    expect(doc).toContain('<link rel="icon" href="/site-icon">');
    expect(doc).toContain(`<style>${PAGE_LITE_CSS}</style>`);
    expect(doc).toContain(`<script type="module" src="${PAGE_LITE_SCRIPT}"></script>`);
    expect(doc).toContain("<script data-asr-tracker>");
    expect(doc).toMatch(/<div id="asr-page"><div style="--p:#b2f64d;[^"]*" data-light-page class="min-h-full antialiased bg-white/);
    expect(doc).toContain("Your call is booked.");
    // The page font from this site (cut to the page's characters), not Google's stylesheet.
    expect(doc).toContain("<style data-asr-fonts>@font-face{");
    expect(doc).toMatch(/<link rel="preload" as="font" type="font\/woff2" href="\/api\/font\?u=[^"]+" crossorigin>/);
    expect(doc).not.toContain("fonts.googleapis.com");
    expect(new URL(google.mock.calls[0]![0]).searchParams.get("text")).toContain("Y");
    // The browser takes over with the same data.
    const data = JSON.parse(/<script id="asr-page-data" type="application\/json">([\s\S]*?)<\/script>/.exec(doc)![1]!);
    expect(data).toMatchObject({ data: { businessName: "Biz <Co>", content: { sections: text } }, dynamic: [] });
    expect(doc).not.toContain("/forms.js");
  });

  it("serves a form's own theme font from this site too, and the form adds no Google link", async () => {
    const formId = "6f1b2a3c-0000-4000-8000-0000000000aa";
    const { DEFAULT_FIELDS, DEFAULT_FORM_SETTINGS } = await import("@asr/core");
    pageForms.value = {
      [formId]: { id: formId, name: "Guide", status: "active", fields: DEFAULT_FIELDS, settings: { ...DEFAULT_FORM_SETTINGS, theme: { font: "Poppins", headingFont: "DM Sans" } }, businessName: "Biz", branding: { primaryColor: null }, customDefs: [] },
    };
    const google = vi.fn(async (url: string) => {
      const family = new URL(url).searchParams.get("family")!.split(":")[0]!;
      return new Response(`@font-face {\n  font-family: '${family}';\n  font-style: normal;\n  src: url(https://fonts.gstatic.com/l/font?kit=${family.length}&v=v1) format('woff2');\n}\n`);
    });
    vi.stubGlobal("fetch", google);
    const doc = await litePageDocument({ subAccountId: "9616a0ab-dee7-4fc5-ab0a-eb29ac2af6c9", page: page([...text, { type: "form", formId, heading: "Get it", id: "ef012345" }]), clientDomain: false, cached: true });
    const families = google.mock.calls.map((c) => new URL(c[0]).searchParams.get("family")!.split(":")[0]);
    // Poppins (the form's own) is added; DM Sans is already the page's.
    expect(families.filter((f) => f === "Poppins")).toHaveLength(1);
    expect(families.filter((f) => f === "DM Sans")).toHaveLength(1);
    expect(doc).toContain("font-family: 'Poppins'");
    expect(doc).not.toContain("fonts.googleapis.com");
  });

  it("uses the app's font without page fonts, Google's stylesheet if it can't be cut, the forms script and noindex", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("down", { status: 503 })));
    const doc = await litePageDocument({
      subAccountId: "9616a0ab-dee7-4fc5-ab0a-eb29ac2af6c9",
      page: page([...text, { type: "hero", heading: "Hi", subheading: "", ctaLabel: "Join", ctaHref: "#popup:6f1b2a3c-0000-4000-8000-000000000000", id: "abcd1234" }], { theme: { primaryColor: "#4f46e5", style: "light", font: "sans" } }),
      clientDomain: false,
      appHost: true,
      noindex: true,
      fields: { utm_source: "fb" },
    });
    expect(doc).toContain('<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Geist:wght@100..900&amp;display=swap">');
    expect(doc).toContain('<script src="/forms.js" defer></script>');
    expect(doc).toContain('<meta name="robots" content="noindex, follow">');
    expect(doc).not.toContain("/site-icon");
    expect(doc).toContain("utm_source");
  });

  it("renders a page tree (content v2): natives, blocks and the tree's style sheet in <head>, no editor attributes", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 500 })));
    const root = [
      { id: "hero1", type: "hero", props: { eyebrow: null, heading: "Block hero", subheading: "Sub", ctaLabel: "Go", ctaHref: "#popup", secondaryCtaLabel: null, secondaryCtaHref: null, imageUrl: null, align: "center" } },
      {
        id: "sec",
        type: "section",
        props: { style: { padding: [40, 0, 40, 0], background: "#f0f0f0" } },
        children: [
          {
            id: "row",
            type: "row",
            props: {},
            children: [
              { id: "c1", type: "column", props: {}, children: [{ id: "h", type: "heading", props: { text: "Tree headline", level: 2, style: { fontSize: 44 } }, responsive: { mobile: { style: { fontSize: 28 } } } }, { id: "b", type: "button", props: { label: "Book now", href: "https://example.com/book" } }, { id: "p", type: "paragraph", props: { html: "<p>Hi <strong>there</strong></p>" } }] },
              { id: "c2", type: "column", props: {}, children: [{ id: "img", type: "picture", props: { src: "https://example.com/a.png", alt: "Pic" } }], hidden: { mobile: true } },
            ],
          },
        ],
      },
    ];
    const { parsePageContent } = await import("@asr/core");
    const content = parsePageContent({ version: 2, theme, seo: { title: "T", description: "" }, root, popup: null });
    const doc = await litePageDocument({ subAccountId: "9616a0ab-dee7-4fc5-ab0a-eb29ac2af6c9", page: { ...(page([]) as object), content } as never, clientDomain: false, cached: true });
    expect(doc).toMatch(/<style data-asr-tree>@layer asr-tree\{[^<]*\.n-h \.asr-h\{font-size:44px\}[^<]*@media \(max-width:767px\)\{[^<]*\.n-h \.asr-h\{font-size:28px\}/);
    expect(doc).toContain("@media (max-width:767px){.n-c2{display:none!important}}");
    expect(doc).toContain("Block hero");
    expect(doc).toContain("Tree headline");
    expect(doc).toContain('<a href="https://example.com/book" target="_blank" rel="noopener noreferrer" class="asr-btn asr-btn-primary asr-btn-md">');
    expect(doc).toContain("<p>Hi <strong>there</strong></p>");
    expect(doc).toContain('class="asr-sec n-sec"');
    expect(doc).not.toContain("data-node-id");
    const data = JSON.parse(/<script id="asr-page-data" type="application\/json">([\s\S]*?)<\/script>/.exec(doc)![1]!);
    // The native elements' part loads before the browser takes over.
    expect(data.dynamic.length).toBeGreaterThan(0);
  });

  it("shows the website's header menu and footer around a page of a published site", async () => {
    const sub = "9616a0ab-dee7-4fc5-ab0a-eb29ac2af6c9";
    const link = (label: string, href: string, active = false) => ({ label, href, newTab: false, active });
    siteChrome.value = {
      websiteId: "3f1b2a3c-0000-4000-8000-0000000000bb",
      name: "Smile <Dental>",
      theme: { primaryColor: "#0e7490" },
      homeHref: `/p/${sub}`,
      nav: [{ ...link("Home", `/p/${sub}`, true), children: [] }, { ...link("About us", `/p/${sub}/about`), children: [] }],
      cta: link("Book now", `/p/${sub}/book`),
      footer: { text: "Open Mon–Sat", links: [link("Privacy", `/p/${sub}/privacy`)], showMenu: true },
    };
    const doc = await litePageDocument({ subAccountId: sub, page: page(text), clientDomain: false, cached: true });
    // App address: the links keep /p/<account> (the client's own domain uses "/<slug>": loadSiteChrome's third argument).
    expect(siteChrome.calls).toEqual([["8779f2dc-8ffe-4ccb-a6db-1860862615ab", sub, true]]);
    const body = /<div id="asr-page">([\s\S]*?)<script id="asr-page-data"/.exec(doc)![1]!;
    expect(body.indexOf("data-site-header")).toBeGreaterThan(-1);
    expect(body.indexOf("data-site-header")).toBeLessThan(body.indexOf("Your call is booked."));
    expect(body.indexOf("data-site-footer")).toBeGreaterThan(body.indexOf("Before the call"));
    expect(body).toContain(`href="/p/${sub}/about"`);
    expect(body).toContain(`href="/p/${sub}" aria-current="page"`);
    expect(body).toContain("Book now");
    expect(body).toContain("Open Mon–Sat");
    expect(body).toContain("Smile &lt;Dental>");
    expect(body).not.toContain("<Dental>");
    // The site's footer takes the place of the page's plain "© year business" line.
    expect(body).not.toContain("©");
    // The browser takes over with the same menu.
    const data = JSON.parse(/<script id="asr-page-data" type="application\/json">([\s\S]*?)<\/script>/.exec(doc)![1]!);
    expect(data.data.chrome.name).toBe("Smile <Dental>");
    // A page in no published website: nothing added.
    siteChrome.value = null;
    const alone = await litePageDocument({ subAccountId: sub, page: page(text), clientDomain: true, cached: true });
    expect(alone).not.toContain("data-site-header");
    expect(alone).toContain("©");
    expect(siteChrome.calls[1]![2]).toBe(false);
  });
});
