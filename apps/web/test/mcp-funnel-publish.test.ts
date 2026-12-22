import { beforeEach, describe, expect, it, vi } from "vitest";

// update_funnel and publish_funnel with the core functions replaced: only the settings passed go to updateFunnelSettings,
// which merges them with what's stored (core's funnel-domain.test.ts, on a real database; tracking is left to set_tracking), checklist items ticked, publish / unpublish with the placeholder guard passed through, admin-only.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const FUNNEL = "22222222-2222-4333-8444-555555555555";
const PRODUCT = "44444444-2222-4333-8444-555555555555";
const calls: unknown[][] = [];
let funnel: { id: string; status: string; settings: Record<string, unknown>; checklist: { key: string; label: string; done: boolean }[]; steps: { name: string; kind: string; slug: string | null }[] };
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    getFunnel: async (_tx: unknown, _s: string, id: string) => (id === FUNNEL ? funnel : null),
    updateFunnelSettings: async (_tx: unknown, _scope: unknown, id: string, input: Record<string, unknown>) => (calls.push(["settings", id, input]), (funnel = { ...funnel, settings: { ...funnel.settings, ...input } }), { automations: {} }),
    setFunnelChecklistItem: async (_tx: unknown, _s: string, _id: string, key: string, done: boolean) => {
      calls.push(["check", key, done]);
      funnel = { ...funnel, checklist: funnel.checklist.map((c) => (c.key === key ? { ...c, done } : c)) };
    },
    publishFunnel: async (_tx: unknown, _s: string, id: string, opts: unknown) => (calls.push(["publish", id, opts]), (funnel = { ...funnel, status: "published" })),
    unpublishFunnel: async (_tx: unknown, _s: string, id: string) => (calls.push(["unpublish", id]), (funnel = { ...funnel, status: "draft" })),
  };
});

const { pageTools } = await import("../src/lib/mcp/tools-pages");

function setup(level: string) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  pageTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

describe("MCP update_funnel / publish_funnel", () => {
  beforeEach(() => {
    calls.length = 0;
    funnel = {
      id: FUNNEL,
      status: "draft",
      settings: { timezone: "Asia/Kolkata", price: "699", metaDatasetId: "", headCode: "<!-- c -->", offerProductId: "" },
      checklist: [{ key: "ads", label: "Set up the ads", done: false }],
      steps: [{ name: "Sales page", kind: "page", slug: "course" }, { name: "Checkout", kind: "checkout", slug: null }],
    };
  });

  it("saves only the settings that are passed and ticks checklist items", async () => {
    const out = (await setup("admin")("update_funnel")({ sub_account_id: SUB, funnel_id: FUNNEL, settings: { offerProductId: PRODUCT, price: "999" }, checklist: [{ key: "ads", done: true }] })) as Record<string, unknown>;
    expect(calls).toEqual([
      ["settings", FUNNEL, { price: "999", offerProductId: PRODUCT }],
      ["check", "ads", true],
    ]);
    expect(out).toMatchObject({ status: "draft", settings: { timezone: "Asia/Kolkata", price: "999", headCode: "<!-- c -->" }, checklist: [{ key: "ads", done: true }], url: `https://crm.example.test/s/${SUB}/funnels/${FUNNEL}` });
  });

  it("publishes (placeholder guard passed through) and returns the live addresses, then takes it offline", async () => {
    const run = setup("admin");
    const out = (await run("publish_funnel")({ funnel_id: FUNNEL, published: true })) as Record<string, unknown>;
    expect(calls).toEqual([["publish", FUNNEL, { allowPlaceholders: false }]]);
    expect(out).toMatchObject({ status: "published", steps: [{ name: "Sales page", liveUrl: `https://crm.example.test/p/${SUB}/course` }, { name: "Checkout", liveUrl: null }] });
    await run("publish_funnel")({ funnel_id: FUNNEL, published: true, allow_placeholders: true });
    expect(calls[1]).toEqual(["publish", FUNNEL, { allowPlaceholders: true }]);
    expect(await run("publish_funnel")({ funnel_id: FUNNEL, published: false })).toMatchObject({ status: "draft" });
  });

  it("only admins; an unknown funnel is refused", async () => {
    await expect(setup("user")("publish_funnel")({ funnel_id: FUNNEL, published: true })).rejects.toThrow("Only admins can change funnels.");
    await expect(setup("user")("update_funnel")({ funnel_id: FUNNEL, settings: { price: "1" } })).rejects.toThrow("Only admins can change funnels.");
    await expect(setup("admin")("update_funnel")({ funnel_id: PRODUCT, settings: { price: "1" } })).rejects.toThrow("No funnel with that id.");
    expect(calls).toEqual([]);
  });
});
