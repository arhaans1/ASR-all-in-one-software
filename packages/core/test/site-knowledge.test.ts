import { describe, expect, it } from "vitest";
import { pageText, readWebsite, sameSiteLinks, siteKnowledgePrompt, writeKnowledgeFromSite, type AiClient, type BrandContext } from "../src";

const brand = { businessName: "Smile Dental", primaryColor: null, voice: null, facts: [] } as unknown as BrandContext;
const html = (body: string, title = "Smile Dental") => `<!doctype html><html><head><title>${title}</title><style>.x{}</style><script>var secret=1</script></head><body>${body}</body></html>`;

const SITE: Record<string, { status?: number; type?: string; body?: string; location?: string }> = {
  "https://smile.example/": {
    body: html(`<nav><a href="/about">About us</a> <a href="/prices">Prices</a> <a href="/contact#map">Contact</a> <a href="/blog/2020/hello">Blog</a>
      <a href="https://other.example/services">Elsewhere</a> <a href="/brochure.pdf">Brochure</a> <a href="/login">Log in</a></nav>
      <h1>Gentle dentistry in Pune</h1><p>Open Mon&ndash;Sat, 10 am &ndash; 7 pm.</p><footer>© Smile Dental</footer><footer>© Smile Dental</footer>`),
  },
  "https://smile.example/about": { body: html("<h2>About</h2><p>Dr. Asha Rao, 12 years.</p>", "About") },
  "https://smile.example/prices": { location: "/pricing" , status: 301 },
  "https://smile.example/pricing": { body: html("<table><tr><td>Cleaning</td><td>&#8377;1,500</td></tr><tr><td>Whitening</td><td>₹6,000</td></tr></table>", "Prices") },
  "https://smile.example/contact": { body: html("<address>12 MG Road, Pune · +91 90000 11111</address>", "Contact") },
};
const fakeFetch = (async (input: string | URL | Request) => {
  const url = String(input);
  const page = SITE[url];
  if (!page) return new Response("missing", { status: 404, headers: { "content-type": "text/html" } });
  if (page.location) return new Response(null, { status: page.status ?? 302, headers: { location: page.location } });
  return new Response(page.body, { status: 200, headers: { "content-type": page.type ?? "text/html; charset=utf-8" } });
}) as typeof fetch;
const publicDns = async () => ["93.184.216.34"];

describe("fill business details from a website", () => {
  it("reads a page's text without scripts, styles or repeated lines", () => {
    const { title, text } = pageText(SITE["https://smile.example/"]!.body!);
    expect(title).toBe("Smile Dental");
    expect(text).toContain("Gentle dentistry in Pune");
    expect(text).toContain("Open Mon–Sat, 10 am – 7 pm.");
    expect(text).not.toContain("secret");
    expect(text.match(/© Smile Dental/g)).toHaveLength(1);
    expect(pageText(SITE["https://smile.example/pricing"]!.body!).text).toContain("Cleaning | ₹1,500");
  });

  it("picks useful links on the same site only", () => {
    const links = sameSiteLinks(SITE["https://smile.example/"]!.body!, "https://smile.example/");
    expect(links.sort()).toEqual(["https://smile.example/about", "https://smile.example/contact", "https://smile.example/prices"]);
  });

  it("reads the site, follows checked redirects and skips pages that fail", async () => {
    const pages = await readWebsite("smile.example", { fetch: fakeFetch, lookup: publicDns });
    expect(pages.map((p) => p.url).sort()).toEqual(["https://smile.example/", "https://smile.example/about", "https://smile.example/contact", "https://smile.example/pricing"]);
    expect(pages.find((p) => p.url.endsWith("/pricing"))!.text).toContain("Whitening | ₹6,000");
  });

  it("refuses private addresses, plain http and files", async () => {
    await expect(readWebsite("https://intranet.example/", { fetch: fakeFetch, lookup: async () => ["10.0.0.5"] })).rejects.toThrow(/isn't public/);
    await expect(readWebsite("http://smile.example/", { fetch: fakeFetch, lookup: publicDns })).rejects.toThrow(/Only https/);
    // A redirect to an internal address is checked again.
    const sneaky = (async () => new Response(null, { status: 302, headers: { location: "https://127.0.0.1/admin" } })) as unknown as typeof fetch;
    await expect(readWebsite("https://smile.example/", { fetch: sneaky, lookup: publicDns })).rejects.toThrow(/isn't public/);
    const pdf = (async () => new Response("%PDF", { status: 200, headers: { "content-type": "application/pdf" } })) as unknown as typeof fetch;
    await expect(readWebsite("https://smile.example/", { fetch: pdf, lookup: publicDns })).rejects.toThrow(/isn't a web page/);
  });

  it("has the AI write the details, keeping what's already there", async () => {
    const pages = await readWebsite("https://smile.example/", { fetch: fakeFetch, lookup: publicDns });
    const fresh = siteKnowledgePrompt(brand, pages, "");
    expect(fresh.prompt).toContain("Whitening | ₹6,000");
    expect(fresh.system).not.toContain("already exist");
    const merged = siteKnowledgePrompt(brand, pages, "Parking behind the clinic.");
    expect(merged.system).toContain("Business details already exist");
    expect(merged.prompt).toContain("Parking behind the clinic.");

    let seen = "";
    const ai: AiClient = {
      provider: "anthropic",
      model: "test-model",
      async generate({ prompt, schema }) {
        seen = prompt;
        return { data: schema.parse({ details: "Services and prices\n- Cleaning: ₹1,500\n" }), inputTokens: 900, outputTokens: 80 };
      },
    };
    const r = await writeKnowledgeFromSite(ai, brand, pages, "");
    expect(seen).toContain("12 MG Road, Pune");
    expect(r).toEqual({ details: "Services and prices\n- Cleaning: ₹1,500", usage: { inputTokens: 900, outputTokens: 80 } });
  });
});
