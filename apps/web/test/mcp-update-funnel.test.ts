import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

// update_funnel and the funnel domain over MCP, with the core functions replaced. Arguments go through each tool's own
// input schema first, as the MCP server does: that's where left-out settings used to be filled with defaults.
vi.mock("server-only", () => ({}));
const calls: unknown[] = [];
const purged: string[] = [];
vi.mock("@/lib/public-cache", () => ({ purgeAccountPages: (s: string) => void purged.push(s), purgePublicCache: () => undefined }));
const SUB = "11111111-2222-4333-8444-555555555555";
const FUNNEL = "22222222-2222-4333-8444-555555555555";
const DOMAIN = "33333333-2222-4333-8444-555555555555";
const PORTAL = "44444444-2222-4333-8444-555555555555";
let domainId: string | null = null;
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    getFunnel: async () => ({ id: FUNNEL, name: "Class", type: "blank", status: "draft", domainId, settings: {}, assets: {}, checklist: [], steps: [{ id: "s1", name: "Offer", kind: "page", key: "custom", pageId: "p1", slug: "offer", url: null }] }),
    funnelGatewayWarning: async () => null,
    updateFunnelSettings: async (_tx: unknown, _s: unknown, _f: string, changes: unknown) => (calls.push(["settings", changes]), { automations: { updated: [], notUpdated: [] } }),
    renameFunnel: async (_tx: unknown, _s: string, _f: string, name: string) => (calls.push(["name", name]), { name }),
    setFunnelDomain: async (_tx: unknown, _s: string, _f: string, id: string | null) => {
      if (id === PORTAL) throw new real.UserFacingError("opens your member portal");
      calls.push(["domain", id]);
      domainId = id;
    },
    instantiateFunnelTemplate: async (_tx: unknown, _s: unknown, input: unknown) => (calls.push(["create", input]), { id: FUNNEL, name: "Class" }),
    listFunnelsOverview: async () => [{ id: FUNNEL, name: "Class", type: "blank", status: "draft", folderId: null, steps: 1, firstSlug: null, domain: "b.example.in", domainId: DOMAIN, visitors: 0, optIns: 0, sales: 0, revenue: {}, updatedAt: new Date(0) }],
    folderNames: async () => new Map(),
    listDomains: async () => [
      { id: "d1", hostname: "a.example.in", status: "active", purpose: "site", homePageId: null, createdAt: new Date(0) },
      { id: DOMAIN, hostname: "b.example.in", status: "active", purpose: "site", homePageId: null, createdAt: new Date(1) },
    ],
  };
});
const { pageTools } = await import("../src/lib/mcp/tools-pages");

const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
const ctx = {
  userId: "u",
  origin: "https://crm.example.test",
  as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
  account: async () => ({ level: "admin", scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
};
pageTools(((name: string, _d: string, input: z.ZodRawShape, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, async (a) => run(z.object(input).parse(a)))) as never, ctx as never);
const run = (name: string, args: Record<string, unknown> = {}) => tools.get(name)!({ sub_account_id: SUB, ...args });

describe("MCP funnel edits", () => {
  beforeEach(() => {
    calls.length = 0;
    purged.length = 0;
    domainId = null;
  });

  it("update_funnel passes on only the settings given", async () => {
    await run("update_funnel", { funnel_id: FUNNEL, settings: { hostName: "Asha" } });
    expect(calls).toEqual([["settings", { hostName: "Asha" }]]);
  });

  it("a name or domain change leaves the settings alone", async () => {
    await run("update_funnel", { funnel_id: FUNNEL, name: "New name" });
    expect(purged).toEqual([]);
    expect(await run("update_funnel", { funnel_id: FUNNEL, domain_id: DOMAIN })).toMatchObject({ domain_id: DOMAIN });
    expect(await run("update_funnel", { funnel_id: FUNNEL, domain_id: null, settings: {} })).toMatchObject({ domain_id: null });
    expect(calls).toEqual([["name", "New name"], ["domain", DOMAIN], ["domain", null]]);
    expect(purged).toEqual([SUB, SUB]);
    await expect(run("update_funnel", { funnel_id: FUNNEL, domain_id: PORTAL })).rejects.toThrow(/member portal/);
  });

  it("create_funnel_from_template keeps the template's defaults for settings left out, and takes a domain", async () => {
    await run("create_funnel_from_template", { type: "blank", name: "Class", settings: { hostName: "Asha" }, domain_id: DOMAIN });
    expect(calls).toEqual([["create", { type: "blank", name: "Class", settings: { hostName: "Asha" }, domainId: DOMAIN }]]);
  });

  it("the reads show the domain, and a picked one comes first in the steps' links", async () => {
    expect(await run("get_funnel", { funnel_id: FUNNEL })).toMatchObject({ domain_id: null, liveDomain: "a.example.in" });
    domainId = DOMAIN;
    expect(await run("get_funnel", { funnel_id: FUNNEL })).toMatchObject({ domain_id: DOMAIN, liveDomain: "b.example.in" });
    expect(await run("list_funnel_steps", { funnel_id: FUNNEL })).toMatchObject({ steps: [{ domainUrls: ["https://b.example.in/offer", "https://a.example.in/offer"] }] });
    expect(await run("list_funnels")).toMatchObject([{ domain: "b.example.in", domain_id: DOMAIN }]);
  });
});
