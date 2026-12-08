import { withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createPage, createSubAccount, webPageText, KNOWLEDGE_IMPORT_MAX, knowledgeFromPage, knowledgeFromUrl, listKnowledgePages, pageContentText, publishPage, type PageContent } from "../src";

const theme = { theme: { primaryColor: "#4f46e5", style: "light", font: "sans" }, seo: { title: "", description: "" } };

describe("webPageText", () => {
  it("keeps the words, drops scripts, styles and markup, one block per line", () => {
    const { title, text } = webPageText(`<!doctype html><html><head><title>Smile Dental &amp; Co</title><style>p{color:red}</style><script>var x = "secret";</script></head>
      <body><nav><a href="/">Home</a> <a href="/about">About</a></nav>
      <h1>Teeth whitening</h1><p>Only &#8377;4,999 per session.<br>Open Mon&ndash;Sat, 9 am to 7 pm.</p>
      <ul><li>Free consultation</li><li>EMI available</li></ul>
      <table><tr><td>Cleaning</td><td>₹999</td></tr></table>
      <footer><nav><a href="/">Home</a> <a href="/about">About</a></nav><p>Call +91 98765 43210</p></footer></body></html>`);
    expect(title).toBe("Smile Dental & Co");
    expect(text).toContain("Teeth whitening\nOnly ₹4,999 per session.\nOpen Mon–Sat, 9 am to 7 pm.");
    expect(text).toContain("- Free consultation\n- EMI available");
    expect(text).toContain("Cleaning | ₹999 |");
    expect(text).toContain("Call +91 98765 43210");
    expect(text).not.toMatch(/secret|color:red|<|href/);
    expect(text.match(/Home About/g)).toHaveLength(1); // the menu repeated in the footer comes once
  });
});

describe("pageContentText", () => {
  it("reads a typed page's words and skips links, images, ids and colours", () => {
    const text = pageContentText({
      ...theme,
      sections: [
        { type: "hero", eyebrow: null, heading: "Crack NEET in 90 days", subheading: "Live classes every evening", ctaLabel: "Join now", ctaHref: "/book", imageUrl: "https://cdn.example.com/a.png", align: "center", accentColor: "#ff0000", formId: "3f1c2d4e-0000-4000-8000-000000000000" },
        { id: "s2", type: "pricing", plans: [{ name: "Basic", price: "₹1,999", features: ["Recordings", "Doubt chat"] }, { name: "Pro", price: "₹4,999", features: ["Recordings", "1:1 mentor"] }] },
        { id: "s3", type: "faq", items: [{ question: "Is there a refund?", answer: "<p>Yes, within <b>7 days</b>.</p>" }] },
      ],
    });
    expect(text).toContain("Crack NEET in 90 days\nLive classes every evening\nJoin now");
    expect(text).toContain("Basic\n₹1,999\nRecordings\nDoubt chat");
    expect(text).toContain("Pro\n₹4,999");
    expect(text).toContain("Is there a refund?\nYes, within 7 days.");
    expect(text).not.toMatch(/https?:|#ff0000|s2|hero|center|\/book|3f1c2d4e/);
  });

  it("reads a website (HTML) page", () => {
    expect(pageContentText({ ...theme, sections: [], html: "<html><body><h2>Hours</h2><p>10 am to 6 pm</p></body></html>" })).toBe("Hours\n10 am to 6 pm");
  });
});

describe("knowledgeFromUrl", () => {
  const publicDns = async () => ["93.184.216.34"];
  const html = (body: string, headers: Record<string, string> = {}) => new Response(body, { headers: { "content-type": "text/html; charset=utf-8", ...headers } });

  it("reads a public page, adding https:// when it's left out", async () => {
    const calls: string[] = [];
    const fetcher = (async (url: string) => {
      calls.push(url);
      return html("<title>Pricing | Smile</title><body><h1>Pricing</h1><p>Cleaning ₹999</p></body>");
    }) as unknown as typeof fetch;
    const page = await knowledgeFromUrl("smile.example.com/pricing", { fetch: fetcher, lookup: publicDns });
    expect(calls).toEqual(["https://smile.example.com/pricing"]);
    expect(page).toEqual({ title: "Pricing | Smile", text: "Pricing\nCleaning ₹999", truncated: false });
  });

  it("refuses private addresses, also after a redirect, and non-pages", async () => {
    await expect(knowledgeFromUrl("https://intranet.example.com", { fetch: (async () => html("x")) as unknown as typeof fetch, lookup: async () => ["10.0.0.5"] })).rejects.toThrow("That address isn't public.");
    await expect(knowledgeFromUrl("http://smile.example.com", { lookup: publicDns })).rejects.toThrow("Only https:// addresses are allowed.");
    const redirecting = (async (url: string) => (url.includes("smile") ? new Response(null, { status: 302, headers: { location: "https://localhost/admin" } }) : html("x"))) as unknown as typeof fetch;
    await expect(knowledgeFromUrl("https://smile.example.com", { fetch: redirecting, lookup: publicDns })).rejects.toThrow("That address isn't public.");
    const pdf = (async () => new Response("%PDF", { headers: { "content-type": "application/pdf" } })) as unknown as typeof fetch;
    await expect(knowledgeFromUrl("https://smile.example.com/menu.pdf", { fetch: pdf, lookup: publicDns })).rejects.toThrow("isn't a web page");
    const missing = (async () => new Response("no", { status: 404 })) as unknown as typeof fetch;
    await expect(knowledgeFromUrl("https://smile.example.com/x", { fetch: missing, lookup: publicDns })).rejects.toThrow("smile.example.com answered 404.");
    const empty = (async () => html("<body><div id='root'></div><script>app()</script></body>")) as unknown as typeof fetch;
    await expect(knowledgeFromUrl("https://smile.example.com", { fetch: empty, lookup: publicDns })).rejects.toThrow("no readable text");
  });

  it("keeps at most the import limit, cut at a line", async () => {
    const long = Array.from({ length: 2000 }, (_, i) => `<p>Line number ${i} about our services</p>`).join("");
    const page = await knowledgeFromUrl("https://smile.example.com", { fetch: (async () => html(`<body>${long}</body>`)) as unknown as typeof fetch, lookup: publicDns });
    expect(page.truncated).toBe(true);
    expect(page.text.length).toBeLessThanOrEqual(KNOWLEDGE_IMPORT_MAX);
    expect(page.text.endsWith("services")).toBe(true);
  });
});

describe("knowledgeFromPage", () => {
  let t: TestDb;
  let owner: string;
  let outsider: string;
  let agencyId: string;
  let subAccountId: string;
  const as = <T>(user: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: user }, fn);

  beforeAll(async () => {
    t = await createTestDb();
    owner = await t.createUser("owner@example.com");
    outsider = await t.createUser("outsider@example.com");
    agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
    subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  it("reads the published version of the account's page, and only for people in the account", async () => {
    const content = (heading: string) => ({ ...theme, sections: [{ id: "h1", type: "hero", eyebrow: null, heading, subheading: "Open 9 to 7", ctaLabel: "Book a visit", ctaHref: "#contact", secondaryCtaLabel: null, secondaryCtaHref: null, imageUrl: null, align: "center" }] }) as unknown as PageContent;
    const page = await as(owner, (tx) => createPage(tx, { agencyId, subAccountId, userId: owner }, { title: "Home", content: content("Gentle dentistry") }));
    await as(owner, (tx) => publishPage(tx, subAccountId, page.id));
    expect(await as(owner, (tx) => knowledgeFromPage(tx, subAccountId, page.id))).toEqual({ title: "Home", text: "Gentle dentistry\nOpen 9 to 7\nBook a visit", truncated: false });
    expect((await as(owner, (tx) => listKnowledgePages(tx, subAccountId))).map((p) => p.title)).toEqual(["Home"]);
    await expect(as(outsider, (tx) => knowledgeFromPage(tx, subAccountId, page.id))).rejects.toThrow("Page not found.");
    expect(await as(outsider, (tx) => listKnowledgePages(tx, subAccountId))).toEqual([]);
  });
});
