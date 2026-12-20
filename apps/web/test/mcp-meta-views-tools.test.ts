import { beforeEach, describe, expect, it, vi } from "vitest";

// The saved Meta Ads view tools, with the core functions that touch the database replaced by an in-memory list
// (the real ones, and their row-level security, are tested in packages/core and packages/db).
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
type Row = { id: string; name: string; cards: string[]; columns: string[]; shared: boolean; isDefault: boolean; pinned: boolean; updatedAt: Date };
let store: Row[] = [];
const calls: unknown[][] = [];
let n = 0;
type Metric = { id: string; key: string; name: string; formula: string; format: string; lowerIsBetter: boolean; description: string; shared: boolean; updatedAt: Date };
let metrics: Metric[] = [];
const funnelCalls: unknown[] = [];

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
    listMetaAdsCustomMetrics: async () => metrics.map((m) => ({ ...m })),
    getMetaAdsCustomMetric: async (_tx: unknown, _sub: string, ref: string) => metrics.find((m) => m.id === ref || m.key === ref) ?? null,
    createMetaAdsCustomMetric: async (_tx: unknown, _sub: string, user: string, input: Omit<Metric, "id" | "key" | "shared" | "updatedAt"> & { shared?: boolean }) => {
      calls.push(["createMetric", user, input]);
      const checked = real.checkFormula(input.formula);
      if (!checked.ok) throw new real.UserFacingError(checked.error);
      if (input.shared && user !== "manager") throw new real.UserFacingError('Saving a metric for the whole team needs "Connect and change Meta Ads".');
      const m: Metric = { id: `10000000-0000-4000-8000-00000000000${++n}`, key: `cm_test${n}abcd`, name: input.name, formula: input.formula, format: input.format ?? "count", lowerIsBetter: !!input.lowerIsBetter, description: input.description ?? "", shared: !!input.shared, updatedAt: new Date() };
      metrics.push(m);
      return { ...m };
    },
    updateMetaAdsCustomMetric: async (_tx: unknown, _sub: string, ref: string, patch: Partial<Metric>) => {
      calls.push(["updateMetric", ref, patch]);
      const m = metrics.find((x) => x.id === ref || x.key === ref);
      if (!m) throw new real.UserFacingError("That metric isn't there any more.");
      for (const [k, v] of Object.entries(patch)) if (v !== undefined) (m as Record<string, unknown>)[k] = v;
      return { ...m };
    },
    deleteMetaAdsCustomMetric: async (_tx: unknown, _sub: string, ref: string) => {
      const m = metrics.find((x) => x.id === ref || x.key === ref);
      if (!m) throw new real.UserFacingError("That metric isn't there any more.");
      metrics = metrics.filter((x) => x !== m);
      return m;
    },
    metaStageVariables: async () => [],
    listMetaAdAccounts: async () => [{ id: "acc-1", adAccountId: "act_1", accountName: "Main" }],
    metaMetricTotals: async () => {
      const m = real.emptyMetaCrm();
      return { currency: "INR", crmCurrency: "INR", spend: 100, impressions: 1000, reach: 0, clicks: 0, linkClicks: 0, metaAddToCart: 10, metaPurchases: 4, crm: { ...m, sales: 2, revenue: 300000, booked: 5, showed: 3, wonDeals: 1, wonValue: 200000 } } as never;
    },
    metaFunnel: async (_tx: unknown, _sub: string, opts: unknown) => {
      funnelCalls.push(opts);
      return {
        model: "first",
        crmCurrency: "INR",
        spend: [{ currency: "INR", amount: 150 }],
        steps: [
          { key: "leads", label: "CRM leads", kind: "crm", count: 4, value: null, rate: null, dropOff: null, dropValue: null },
          { key: "won", label: "Won", kind: "crm", count: 1, value: 100000, rate: 25, dropOff: 3, dropValue: 50000 },
        ],
        pipelines: [{ id: "20000000-0000-4000-8000-000000000001", name: "Sales" }],
        pipelineId: "20000000-0000-4000-8000-000000000001",
        leakage: { noShows: 1, lostDeals: 1, lostValue: 50000, openDeals: 1, openValue: 20000, addToCart: 10, purchases: 4, abandonedCarts: 6 },
        options: { campaigns: [], adsets: [], ads: [] },
        filter: { campaign: null, adset: null, ad: null },
        capped: false,
      };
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
    metrics = [];
    calls.length = 0;
    funnelCalls.length = 0;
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

  it("creates a custom metric from a template, pins it on a view, and uses its key in views", async () => {
    const t = setup();
    const v = (await t("create_meta_ads_view")({ sub_account_id: SUB, name: "Mine", cards: ["spend"], columns: ["spend"], shared: false, is_default: false, pinned: true })) as Row;
    const out = (await t("create_meta_ads_custom_metric")({ sub_account_id: SUB, template: "money_lost_carts", shared: false, add_to_view_id: v.id, add_as: "both" })) as { metric: Metric & { canEdit: boolean }; view: Row; appUrl: string };
    expect(out.metric).toMatchObject({ name: "Money lost on abandoned carts", formula: "(meta_add_to_cart - meta_purchases) * aov", canEdit: true, shared: false });
    expect(out.view.cards).toEqual(["spend", out.metric.key]);
    expect(out.view.columns).toEqual(["spend", out.metric.key]);
    expect(out.appUrl).toBe(`https://crm.example.test/s/${SUB}/meta-ads?view=${v.id}`);

    // Views take custom keys the person sees, and refuse ones that aren't there.
    const u = (await t("update_meta_ads_view")({ sub_account_id: SUB, view_id: v.id, remove_cards: [out.metric.key] })) as Row;
    expect(u.cards).toEqual(["spend"]);
    await expect(t("update_meta_ads_view")({ sub_account_id: SUB, view_id: v.id, add_columns: ["cm_nothere12"] })).rejects.toThrow("no custom metric cm_nothere12");

    const list = (await t("list_meta_ads_custom_metrics")({ sub_account_id: SUB })) as { metrics: Metric[]; templates: { id: string }[]; canShare: boolean };
    expect(list.metrics.map((m) => m.key)).toEqual([out.metric.key]);
    expect(list.templates.map((x) => x.id)).toEqual(expect.arrayContaining(["abandoned_carts", "money_lost_carts", "money_lost_no_shows", "money_lost_deals"]));
    expect(list.canShare).toBe(false);
  });

  it("refuses bad formulas and shared metrics without Meta Ads manage; updates and deletes", async () => {
    const t = setup();
    await expect(t("create_meta_ads_custom_metric")({ sub_account_id: SUB, name: "Bad", formula: "spend + nope", shared: false, add_as: "both" })).rejects.toThrow("isn't a metric");
    await expect(t("create_meta_ads_custom_metric")({ sub_account_id: SUB, name: "Team", formula: "spend", shared: true, add_as: "both" })).rejects.toThrow('needs "Connect and change Meta Ads"');
    await expect(t("create_meta_ads_custom_metric")({ sub_account_id: SUB, shared: false, add_as: "both" })).rejects.toThrow("Give a name and a formula");
    const { metric } = (await t("create_meta_ads_custom_metric")({ sub_account_id: SUB, name: "Carts", formula: "meta_add_to_cart - meta_purchases", shared: false, add_as: "both" })) as { metric: Metric };
    expect(await t("update_meta_ads_custom_metric")({ sub_account_id: SUB, metric: metric.key, name: "Abandoned", lower_is_better: true })).toMatchObject({ name: "Abandoned", lowerIsBetter: true, key: metric.key });
    expect(await t("delete_meta_ads_custom_metric")({ sub_account_id: SUB, metric: metric.id })).toEqual({ deleted: { id: metric.id, key: metric.key, name: "Abandoned" } });
    expect(metrics).toEqual([]);
  });

  it("previews a formula over the account's totals with each variable's value", async () => {
    const t = setup();
    const out = (await t("preview_meta_ads_custom_metric")({ sub_account_id: SUB, formula: "(meta_add_to_cart - meta_purchases) * aov", format: "crm_money", touch: "first", range: "last_30d" })) as { value: number; formatted: string; variables: Record<string, number | null> };
    // AOV = 1,500 rupees; 6 abandoned carts → 9,000 rupees (kept in paise).
    expect(out.variables).toMatchObject({ meta_add_to_cart: 10, meta_purchases: 4, aov: 1500 });
    expect(out.value).toBe(900000);
    expect(out.formatted).toContain("9,000");
    await expect(t("preview_meta_ads_custom_metric")({ sub_account_id: SUB, touch: "first", range: "last_30d" })).rejects.toThrow("Give a metric");
  });

  it("returns the funnel with values in major units and a link to the Funnel tab", async () => {
    const t = setup();
    const out = (await t("get_meta_ads_funnel")({ sub_account_id: SUB, touch: "last", range: "last_7d", campaign_id: "123", pipeline_id: "all" })) as { steps: { key: string; value: number | null; dropValue: number | null }[]; leakage: { lostValue: number }; appUrl: string };
    expect(funnelCalls[0]).toMatchObject({ model: "last", adAccountIds: ["act_1"], matchedOnly: false, campaignId: "123", pipelineId: "all" });
    expect(out.steps.find((s) => s.key === "won")).toMatchObject({ value: 1000, dropValue: 500 });
    expect(out.leakage.lostValue).toBe(500);
    expect(out.appUrl).toBe(`https://crm.example.test/s/${SUB}/meta-ads?level=funnel&range=last_7d&touch=last&campaign=123&pipeline=all`);
  });

  it("refuses the custom metric and funnel tools without the Meta Ads module", async () => {
    const t = setup({ modules: ["contacts"] });
    await expect(t("list_meta_ads_custom_metrics")({ sub_account_id: SUB })).rejects.toThrow("Meta Ads isn't turned on");
    await expect(t("get_meta_ads_funnel")({ sub_account_id: SUB, touch: "first", range: "last_30d" })).rejects.toThrow("Meta Ads isn't turned on");
  });
});
