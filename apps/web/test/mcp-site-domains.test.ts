import { beforeEach, describe, expect, it, vi } from "vitest";

// Pages' live addresses over MCP never use a member portal's domain (purpose "portal"), even when it sorts first;
// with only a portal domain they fall back to the app's address. The core reads are replaced.
vi.mock("server-only", () => ({}));
vi.mock("@/lib/public-cache", () => ({ purgeAccountPages: () => undefined, purgePublicCache: () => undefined }));
const SUB = "11111111-2222-4333-8444-555555555555";
const FUNNEL = "22222222-2222-4333-8444-555555555555";
const HOME = "33333333-2222-4333-8444-555555555555";
const THANKS = "44444444-2222-4333-8444-555555555555";
const STEPS = [
  { id: "s1", key: "landing", name: "Landing", kind: "page", pageId: HOME, slug: "offer", url: null, publishedAt: new Date(0) },
  { id: "s2", key: "thanks", name: "Thanks", kind: "page", pageId: THANKS, slug: "thanks", url: null, publishedAt: new Date(0) },
];
const PORTAL = { id: "d1", hostname: "community.example.in", status: "active", purpose: "portal", homePageId: null, createdAt: new Date(0) };
const SITE = { id: "d2", hostname: "example.in", status: "active", purpose: "site", homePageId: HOME, createdAt: new Date(1) };
let domains: unknown[] = [];

vi.mock("@asr/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asr/core")>()),
  listDomains: async () => domains,
  getFunnel: async () => ({ id: FUNNEL, name: "Course", status: "published", steps: STEPS }),
  funnelStepDetails: async () => STEPS.map((s) => ({ stepId: s.id, pageId: s.pageId, forms: [], updatedAt: null })),
  funnelStats: async () => ({ steps: [] }),
  getPage: async (_tx: unknown, _s: string, id: string) => ({ id, slug: STEPS.find((s) => s.pageId === id)!.slug, content: { sections: [] } }),
  publishPage: async () => undefined,
  syncPageFunnels: async () => undefined,
}));

const { pageTools } = await import("../src/lib/mcp/tools-pages");
const { siteTools } = await import("../src/lib/mcp/tools-sites");

const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
const ctx = {
  userId: "u",
  origin: "https://crm.example.test",
  as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
  service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
  account: async () => ({ level: "admin", modules: ["funnels"], features: {}, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
};
pageTools(tool, ctx as never);
siteTools(tool, ctx as never);
const run = (name: string, args: Record<string, unknown> = {}) => tools.get(name)!({ sub_account_id: SUB, funnel_id: FUNNEL, ...args });

describe("MCP live addresses with a member portal domain", () => {
  beforeEach(() => void (domains = [PORTAL, SITE]));

  it("get_funnel_step uses the site domain, with its home page at /", async () => {
    expect(await run("get_funnel_step", { step_id: "s1" })).toMatchObject({ liveUrl: "https://example.in/", appUrl: `https://crm.example.test/p/${SUB}/offer` });
    expect(await run("get_funnel_step", { step_id: "s2" })).toMatchObject({ liveUrl: "https://example.in/thanks" });
  });

  it("list_funnel_steps and publish_page list site domains only", async () => {
    const out = (await run("list_funnel_steps")) as { steps: { domainUrls: string[] }[] };
    expect(out.steps.map((s) => s.domainUrls)).toEqual([["https://example.in/"], ["https://example.in/thanks"]]);
    expect(await run("publish_page", { page_id: THANKS })).toMatchObject({ domainUrls: ["https://example.in/thanks"] });
  });

  it("falls back to the app's address when the account only has a portal domain", async () => {
    domains = [PORTAL];
    expect(await run("get_funnel_step", { step_id: "s2" })).toMatchObject({ liveUrl: `https://crm.example.test/p/${SUB}/thanks` });
    const out = (await run("list_funnel_steps")) as { steps: { liveUrl: string; domainUrls: string[] }[] };
    expect(out.steps.map((s) => s.domainUrls)).toEqual([[], []]);
    expect(out.steps[1]!.liveUrl).toBe(`https://crm.example.test/p/${SUB}/thanks`);
    expect(await run("publish_page", { page_id: THANKS })).toMatchObject({ liveUrl: `https://crm.example.test/p/${SUB}/thanks`, domainUrls: [] });
  });
});
