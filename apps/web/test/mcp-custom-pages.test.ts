import { beforeEach, describe, expect, it, vi } from "vitest";

// save_custom_page and get_custom_page_guide, with the core functions replaced: which saves run, funnel placement,
// publishing and the reply.
vi.mock("server-only", () => ({}));
process.env.APP_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");
vi.mock("@/lib/public-cache", () => ({ purgeAccountPages: () => void calls.push("purge") }));
const calls: string[] = [];
let savedHtml = "";
const FORMS = [{ formId: "f1", name: "Quiz", created: true, updated: false, fields: [], warnings: [] }];
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  const page = (id: string, html = true) => ({ id, title: "Quiz", slug: "quiz", publishedAt: calls.includes(`publish:${id}`) ? new Date() : null, content: html ? { html: '<main><h1>Free class</h1><p>Join us</p><p>Join us</p></main>', sections: [] } : { sections: [] } });
  return {
    ...real,
    getPage: async (_tx: unknown, _s: string, id: string) => (id === "missing" ? null : page(id, id !== SECTIONS)),
    saveHtmlPage: async (_tx: unknown, _s: string, id: string, html: string) => (calls.push(`save:${id}`), (savedHtml = html), { html, forms: FORMS }),
    createHtmlPage: async (_tx: unknown, _scope: unknown, input: { title: string; slug?: string }) => (calls.push(`create:${input.title}:${input.slug ?? ""}`), { id: NEW, slug: "quiz", html: "<p>x</p>", forms: FORMS }),
    getFunnel: async () => ({ steps: [{ id: "s1" }, { id: "s2" }] }),
    addFunnelStep: async (_tx: unknown, _scope: unknown, funnelId: string, input: { pageId: string; name: string; afterStepId: string | null }) => (calls.push(`step:${funnelId}:${input.pageId}:${input.name}:${input.afterStepId}`), { id: "s3", pageId: input.pageId }),
    moveFunnelStep: async (_tx: unknown, _s: string, _f: string, id: string, to: number) => (calls.push(`move:${id}:${to}`), []),
    publishPage: async (_tx: unknown, _s: string, id: string) => void calls.push(`publish:${id}`),
    syncPageFunnels: async () => void calls.push("sync"),
    syncPageFunnelsQuietly: async () => void calls.push("sync-quiet"),
  };
});

const { customPageTools } = await import("../src/lib/mcp/tools-custom-pages");
const SUB = "11111111-2222-4333-8444-555555555555";
const FUNNEL = "22222222-2222-4333-8444-555555555555";
const PAGE = "33333333-2222-4333-8444-555555555555";
const NEW = "44444444-2222-4333-8444-555555555555";
const SECTIONS = "55555555-2222-4333-8444-555555555555";

function setup(level = "admin") {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level, modules: ["funnels"], features: {}, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  customPageTools(tool, ctx as never);
  return tools;
}

describe("MCP custom pages", () => {
  beforeEach(() => void ((calls.length = 0), (savedHtml = "")));

  it("creates a page as a funnel step, publishes it and returns its forms and links", async () => {
    const out = (await setup().get("save_custom_page")!({ sub_account_id: SUB, title: "Quiz", html: "<p>x</p>", funnel_id: FUNNEL, step_name: "Assessment", position: 1, publish: true })) as Record<string, unknown>;
    expect(calls).toEqual(["create:Quiz:", `step:${FUNNEL}:${NEW}:Assessment:null`, "move:s3:0", `publish:${NEW}`, "sync", "purge"]);
    expect(out).toMatchObject({ id: NEW, created: true, published: true, forms: FORMS, liveUrl: `https://crm.example.test/p/${SUB}/quiz`, funnelUrl: `https://crm.example.test/s/${SUB}/funnels/${FUNNEL}` });
    expect(String(out.previewUrl)).toContain(`https://crm.example.test/preview/${SUB}/${NEW}`);
  });

  it("updates an existing page's HTML only, as a draft", async () => {
    const out = (await setup("user").get("save_custom_page")!({ sub_account_id: SUB, page_id: PAGE, html: "<p>y</p>", publish: false })) as Record<string, unknown>;
    // Its forms go on to the funnel's next step when the page is a funnel step.
    expect(calls).toEqual([`save:${PAGE}`, "sync-quiet"]);
    expect(out).toMatchObject({ id: PAGE, created: false, published: false, forms: FORMS });
  });

  it("refuses unclear or unsafe calls", async () => {
    const run = setup("user").get("save_custom_page")!;
    await expect(run({ html: "<p>x</p>" })).rejects.toThrow(/title/);
    await expect(run({ page_id: PAGE, title: "x", html: "<p>x</p>" })).rejects.toThrow(/only the HTML/);
    await expect(run({ title: "x", funnel_id: FUNNEL, html: "<p>x</p>" })).rejects.toThrow(/Only admins/);
    await expect(run({ page_id: SECTIONS, html: "<p>x</p>" })).rejects.toThrow(/built from sections/);
    expect(calls).toEqual([]);
  });

  it("reads a custom page's HTML whole or around a search, and edits only what's asked", async () => {
    const tools = setup("user");
    const whole = (await tools.get("get_page_html")!({ sub_account_id: SUB, page_id: PAGE })) as Record<string, unknown>;
    expect(whole).toMatchObject({ id: PAGE, html: expect.stringContaining("<h1>Free class</h1>"), outline: expect.any(Array) });
    const found = (await tools.get("get_page_html")!({ sub_account_id: SUB, page_id: PAGE, search: "free CLASS" })) as { matches: { snippet: string }[] };
    expect(found.matches).toHaveLength(1);
    expect(found).not.toHaveProperty("html");

    const out = await tools.get("edit_page_html")!({ sub_account_id: SUB, page_id: PAGE, edits: [{ find: "Free class", replace: "Free masterclass" }, { find: "Join us", replace: "Save my seat", all: true }] });
    expect(out).toMatchObject({ ok: true, page_id: PAGE, replaced: 3, forms: FORMS });
    expect(savedHtml).toBe("<main><h1>Free masterclass</h1><p>Save my seat</p><p>Save my seat</p></main>");

    // All or none: an ambiguous or missing find saves nothing.
    calls.length = 0;
    await expect(tools.get("edit_page_html")!({ sub_account_id: SUB, page_id: PAGE, edits: [{ find: "Free class", replace: "x" }, { find: "Join us", replace: "y" }] })).rejects.toThrow();
    await expect(tools.get("edit_page_html")!({ sub_account_id: SUB, page_id: PAGE, edits: [{ find: "Nowhere", replace: "y" }] })).rejects.toThrow();
    await expect(tools.get("edit_page_html")!({ sub_account_id: SUB, page_id: SECTIONS, edits: [{ find: "a", replace: "b" }] })).rejects.toThrow(/built from sections/);
    await expect(tools.get("get_page_html")!({ sub_account_id: SUB, page_id: "missing" })).rejects.toThrow(/No page/);
    expect(calls).toEqual([]);
  });

  it("gives the build guide, whole or by topic, with the app's address filled in", async () => {
    const guide = setup().get("get_custom_page_guide")!;
    const all = ((await guide({})) as { guide: string }).guide;
    expect(all).toContain('data-asr-form="auto"');
    expect(all).toContain("https://crm.example.test/pay/PRODUCT_ID");
    expect(all).not.toMatch(/\bAPP\//);
    const one = ((await guide({ topic: "scoring" })) as { guide: string }).guide;
    expect(one).toContain("data-asr-score");
    expect(one).not.toContain("data-asr-popup");
  });
});
