import { beforeEach, describe, expect, it, vi } from "vitest";

// The saved Meta Ads view tools, with the core functions that touch the database replaced by an in-memory list
// (the real ones, and their row-level security, are tested in packages/core and packages/db).
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
type Row = { id: string; name: string; cards: string[]; columns: string[]; shared: boolean; isDefault: boolean; pinned: boolean; updatedAt: Date };
let store: Row[] = [];
const calls: unknown[][] = [];
let n = 0;

vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    listMetaAdsViews: async () => store.map((r) => ({ ...r })),
    getMetaAdsView: async (_tx: unknown, _sub: string, id: string) => store.find((r) => r.id === id) ?? null,
    createMetaAdsView: async (_tx: unknown, sub: string, user: string, input: { name: string; cards: string[]; columns: string[]; shared?: boolean; isDefault?: boolean; pinned?: boolean }) => {
      calls.push(["create", sub, user, input]);
      if (input.shared && user !== "manager") throw new real.UserFacingError("Saving a view for the whole team needs \"Connect and change Meta Ads\".");
      const id = `00000000-0000-4000-8000-00000000000${++n}`;
      if (input.isDefault) for (const r of store) if (r.shared === !!input.shared) r.isDefault = false;
      store.push({ id, name: input.name, cards: input.cards, columns: input.columns, shared: !!input.shared, isDefault: !!input.isDefault, pinned: !!input.pinned, updatedAt: new Date() });
      return id;
    },
    updateMetaAdsView: async (_tx: unknown, _sub: string, _user: string, id: string, patch: Partial<Row>) => {
      calls.push(["update", id, patch]);
      const r = store.find((x) => x.id === id);
      if (!r) throw new real.UserFacingError("That view isn't there any more.");
      if (patch.isDefault) for (const x of store) if (x.shared === r.shared) x.isDefault = false;
      for (const [k, v] of Object.entries(patch)) if (v !== undefined) (r as Record<string, unknown>)[k] = v;
      return { ...r };
    },
    deleteMetaAdsView: async (_tx: unknown, _sub: string, id: string) => {
      calls.push(["delete", id]);
      store = store.filter((r) => r.id !== id);
    },
  };
});

const { metaViewTools } = await import("../src/lib/mcp/tools-meta-views");

function setup(opts: { modules?: string[]; userId?: string; permissions?: string[] } = {}) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const userId = opts.userId ?? "u";
  const ctx = {
    userId,
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async () => {
      throw new Error("no service connection");
    },
    account: async () => ({ level: "user", modules: opts.modules ?? ["meta_ads"], permissions: opts.permissions ?? ["meta_ads.view"], scope: { agencyId: "a", subAccountId: SUB, userId } }),
  };
  metaViewTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

describe("MCP saved Meta Ads views", () => {
  beforeEach(() => {
    store = [];
    calls.length = 0;
    n = 0;
  });

  it("lists the metric catalog by category with the presets", async () => {
    const t = setup();
    const out = (await t("list_meta_ads_metrics")({})) as { categories: { key: string; label: string; metrics: { id: string; lowerIsBetter: boolean }[] }[]; presets: { key: string }[] };
    expect(out.categories.map((c) => c.label)).toEqual(["Delivery", "Engagement", "Video", "Meta conversions", "CRM & Revenue", "Unit economics"]);
    const ids = out.categories.flatMap((c) => c.metrics.map((m) => m.id));
    for (const id of ["spend", "unique_outbound_ctr", "hook_rate", "thruplay_rate", "meta_roas", "show_rate", "won_value", "cac", "true_roas"]) expect(ids).toContain(id);
    expect(out.categories.find((c) => c.key === "unit")!.metrics.find((m) => m.id === "cpl")!.lowerIsBetter).toBe(true);
    expect(out.presets.map((p) => p.key)).toEqual(expect.arrayContaining(["standard", "call_funnel", "ecommerce", "creative_testing", "executive"]));
  });

  it("refuses people without the Meta Ads module", async () => {
    const t = setup({ modules: ["contacts"] });
    await expect(t("list_meta_ads_views")({ sub_account_id: SUB })).rejects.toThrow("Meta Ads isn't turned on");
    await expect(t("create_meta_ads_view")({ sub_account_id: SUB, name: "Mine", shared: false, is_default: false, pinned: true })).rejects.toThrow("Meta Ads isn't turned on");
    expect(calls).toEqual([]);
  });

  it("creates a view from a preset with cards added and removed, as the person", async () => {
    const t = setup();
    const v = (await t("create_meta_ads_view")({ sub_account_id: SUB, name: "Hooks", from_preset: "creative_testing", add_cards: ["revenue"], remove_columns: ["spend"], shared: false, is_default: true, pinned: true })) as Row & { appUrl: string };
    const [, sub, user, input] = calls[0] as [string, string, string, { cards: string[]; columns: string[] }];
    expect([sub, user]).toEqual([SUB, "u"]);
    expect(input.cards.at(-1)).toBe("revenue");
    expect(input.columns).not.toContain("spend");
    expect(v).toMatchObject({ name: "Hooks", shared: false, isDefault: true, pinned: true });
    expect(v.appUrl).toBe(`https://crm.example.test/s/${SUB}/meta-ads?view=${v.id}`);

    const list = (await t("list_meta_ads_views")({ sub_account_id: SUB })) as { opensByDefault: { kind: string; name: string }; views: Row[]; canShare: boolean };
    expect(list.opensByDefault).toMatchObject({ kind: "view", name: "Hooks" });
    expect(list.views).toHaveLength(1);
    expect(list.canShare).toBe(false);
  });

  it("passes on the refusal for shared views without Meta Ads manage", async () => {
    const t = setup();
    await expect(t("create_meta_ads_view")({ sub_account_id: SUB, name: "Team", shared: true, is_default: false, pinned: true })).rejects.toThrow('needs "Connect and change Meta Ads"');
  });

  it("updates, pins, sets and clears the default, and deletes", async () => {
    const t = setup();
    const v = (await t("create_meta_ads_view")({ sub_account_id: SUB, name: "Mine", cards: ["spend", "cpl"], columns: ["spend"], shared: false, is_default: false, pinned: false })) as Row;
    const u = (await t("update_meta_ads_view")({ sub_account_id: SUB, view_id: v.id, name: "Mine 2", add_cards: ["cac", "spend"], remove_cards: ["cpl"] })) as Row;
    expect(u).toMatchObject({ name: "Mine 2", cards: ["spend", "cac"], columns: ["spend"] });
    // Columns left alone aren't sent.
    expect((calls.at(-1)![2] as { columns?: unknown }).columns).toBeUndefined();

    expect(await t("pin_meta_ads_view")({ sub_account_id: SUB, view_id: v.id, pinned: true })).toMatchObject({ pinned: true });
    expect(await t("set_default_meta_ads_view")({ sub_account_id: SUB, view_id: v.id, shared: false })).toEqual({ opensByDefault: { kind: "view", key: v.id, name: "Mine 2" } });
    expect(await t("set_default_meta_ads_view")({ sub_account_id: SUB, shared: false })).toEqual({ opensByDefault: { kind: "preset", key: "standard", name: "Standard" } });

    expect(await t("delete_meta_ads_view")({ sub_account_id: SUB, view_id: v.id })).toEqual({ deleted: v.id });
    expect(store).toEqual([]);
    await expect(t("update_meta_ads_view")({ sub_account_id: SUB, view_id: v.id, pinned: true })).rejects.toThrow("isn't there");
  });
});
