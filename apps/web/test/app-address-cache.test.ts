import { afterEach, describe, expect, it, vi } from "vitest";

// Built pages at their app address (/p/<account>/<slug>) come from the edge cache (docs/FUNNELS.md "Speed"): the copy
// the proxy sends plain visits to, for accounts without their own domain and every funnel type.
process.env.APP_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");
const SUB = "9616a0ab-dee7-4fc5-ab0a-eb29ac2af6c9";
const db = vi.hoisted(() => ({ pages: new Map<string, unknown>(), ab: new Set<string>(), moved: new Map<string, string>(), tags: [] as string[][] }));
vi.mock("server-only", () => ({}));
// Every read "as a visitor"; the page's own tracking (Pixel, head code) exists: only Meta's Pixel reaches an app address, never custom code.
vi.mock("@asr/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asr/db")>()),
  getDatabase: () => null,
  withAnon: async (_db: unknown, fn: (tx: unknown) => unknown) => fn({}),
  withService: async () => null,
}));
vi.mock("@asr/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asr/core")>()),
  getPublishedPage: async (_tx: unknown, sub: string, slug: string) => db.pages.get(`${sub}/${slug}`) ?? null,
  pageAbRunning: async (_tx: unknown, id: string) => db.ab.has(id),
  publishedPageTracking: async () => ({ pixelId: "123456789012345", headCode: "<script>window.HEAD_CODE=1</script>", bodyCode: "", lead: true }),
}));
vi.mock("@asr/core/domains", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asr/core/domains")>()),
  pageSlugRedirect: async (_tx: unknown, sub: string, slug: string) => db.moved.get(`${sub}/${slug}`) ?? null,
}));
vi.mock("@/lib/page-forms", () => ({ loadPageForms: async () => ({}), loadPageCalendars: async () => ({}), loadPageReviews: async () => null }));
vi.mock("@/lib/public-cache", () => ({ tagPublicRender: async (tags: string[]) => void db.tags.push(tags) }));

const { GET, dynamic } = await import("../src/app/cdn/p/[subAccountId]/[slug]/route");

const theme = { primaryColor: "#b2f64d", style: "light", font: "sans" };
const page = (id: string, sections: unknown[], extra: Record<string, unknown> = {}) => ({
  id,
  title: "Offer",
  businessName: "Get Paid Clients",
  content: { theme, seo: { title: "Free webinar", description: "" }, sections, popup: null, headCode: "<script>window.PAGE_CODE=1</script>", ...extra },
});
const text = [{ type: "text", heading: "Join the free class", body: "Sunday 7 pm", id: "t1" }];
const visit = (slug: string, sub = SUB) => GET(new Request(`https://crm.example.test/cdn/p/${sub}/${slug}`), { params: Promise.resolve({ subAccountId: sub, slug }) });

afterEach(() => {
  db.pages.clear();
  db.ab.clear();
  db.moved.clear();
  db.tags.length = 0;
  vi.unstubAllGlobals();
});

describe("a built page's app address from the edge cache", () => {
  it("is static, light, tagged with its account, and runs the Meta Pixel but no custom code", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 503 }))); // fonts: Google unreachable
    db.pages.set(`${SUB}/webinar`, page("11111111-1111-4111-8111-111111111111", text));
    expect(dynamic).toBe("force-static");
    const res = await visit("webinar");
    expect(res.status).toBe(200);
    const doc = await res.text();
    expect(doc).toContain("Join the free class");
    expect(doc).toContain("<script data-asr-tracker>");
    // (The page's data for the script carries its settings as escaped JSON; the code never runs here.)
    expect(doc).not.toContain("<script>window.HEAD_CODE");
    expect(doc).not.toContain("<script>window.PAGE_CODE");
    // The Pixel (Meta's base code with the digits-only id, and PageView) loads on app addresses too.
    expect(doc).toContain("fbq('init','123456789012345'");
    expect(doc).toContain("PageView");
    expect(doc).not.toContain('<link rel="icon" href="/site-icon">'); // the app's own icon on its addresses
    expect(doc).not.toContain("_asr_ab");
    expect(res.headers.get("server-timing")).toMatch(/cached copy made/);
    // One cached copy for every visitor: Next adds s-maxage and stale-while-revalidate (ISR); nothing varies or sets a cookie.
    expect(res.headers.get("cache-control")).toBeNull();
    expect(res.headers.get("vary")).toBeNull();
    expect(res.headers.get("set-cookie")).toBeNull();
    expect(db.tags).toEqual([[`site:${SUB}`]]);
  });

  it("a page in a running split test moves its visitor onto the proxy (their own version)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 503 })));
    db.pages.set(`${SUB}/vsl`, page("22222222-2222-4222-8222-222222222222", text));
    db.ab.add("22222222-2222-4222-8222-222222222222");
    const doc = await (await visit("vsl")).text();
    expect(doc).toContain("_asr_ab");
    expect(doc).toContain(`/p/${SUB}/vsl`);
  });

  it("isn't for website pages, Order form pages or unknown addresses (those stay per visit)", async () => {
    db.pages.set(`${SUB}/site`, page("33333333-3333-4333-8333-333333333333", [], { html: "<p>Home</p>" }));
    db.pages.set(`${SUB}/order`, page("44444444-4444-4444-8444-444444444444", [...text, { type: "checkout", id: "c1" }]));
    for (const slug of ["site", "order", "nothing"]) expect((await visit(slug)).status).toBe(404);
    expect((await visit("x", "not-an-account")).status).toBe(404);
  });

  it("an address that just changed answers the 308 to the new one", async () => {
    db.moved.set(`${SUB}/old-bonus`, "free-bonus");
    const res = await visit("old-bonus");
    expect(res.status).toBe(308);
    expect(res.headers.get("location")).toBe(`/p/${SUB}/free-bonus`);
  });
});
