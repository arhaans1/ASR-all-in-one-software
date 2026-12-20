import { subAccountMembers, withUser, type UserTx } from "@asr/db";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  adsFunnel,
  adsFunnelInput,
  chooseMetaView,
  cleanMetricIds,
  createAgency,
  createMetaAdsView,
  createSubAccount,
  deleteMetaAdsView,
  emptyMetaCrm,
  formatMetric,
  listMetaAdsViews,
  META_METRIC_CATEGORIES,
  META_METRICS,
  META_VIEW_PRESETS,
  metricIdsParam,
  metricValue,
  STANDARD_VIEW,
  updateMetaAdsView,
  type MetaAdsView,
  type MetaMetricInput,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

const input = (o: Partial<MetaMetricInput> = {}): MetaMetricInput => ({
  currency: "INR",
  crmCurrency: "INR",
  spend: 1000,
  impressions: 20000,
  reach: 10000,
  clicks: 400,
  linkClicks: 250,
  outboundClicks: 200,
  uniqueOutboundClicks: 150,
  metaLeads: 20,
  metaPurchases: 4,
  metaPurchaseValue: 3000,
  metaAddToCart: 12,
  video: { plays3s: 5000, p25: 2500, p50: 1500, p75: 1000, p100: 500, thruplay: 800 },
  crm: { ...emptyMetaCrm(), leads: 25, booked: 10, showed: 6, sales: 3, customers: 2, revenue: 450000, wonDeals: 1, wonValue: 100000 },
  ...o,
});

describe("metric catalog", () => {
  it("has every metric the dashboards promise, each in a known category, ids unique", () => {
    const ids = META_METRICS.map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const m of META_METRICS) expect(Object.keys(META_METRIC_CATEGORIES)).toContain(m.category);
    for (const id of ["spend", "impressions", "reach", "frequency", "clicks", "link_clicks", "outbound_clicks", "unique_outbound_clicks", "ctr", "unique_outbound_ctr", "cpc", "cpm",
      "meta_leads", "cost_per_meta_lead", "meta_purchases", "meta_purchase_value", "meta_roas", "video_3s_views", "hook_rate", "p25_rate", "p50_rate", "p75_rate", "p100_rate", "thruplay_rate",
      "crm_leads", "booked", "showed", "show_rate", "sales", "customers", "revenue", "won_deals", "won_value", "cpl", "cost_per_booking", "cac", "true_roas"]) {
      expect(ids).toContain(id);
    }
    // Every preset only uses known metrics, within the limits.
    for (const p of META_VIEW_PRESETS) {
      expect(cleanMetricIds(p.cards)).toEqual(p.cards);
      expect(cleanMetricIds(p.columns)).toEqual(p.columns);
      expect(p.cards.length).toBeLessThanOrEqual(16);
      expect(p.columns.length).toBeLessThanOrEqual(24);
    }
  });

  it("works out rates, costs and ROAS, and leaves them empty rather than dividing by zero or mixing currencies", () => {
    const m = input();
    expect(metricValue("frequency", m)).toBe(2);
    expect(metricValue("cpm", m)).toBe(50);
    expect(metricValue("ctr", m)).toBe(2);
    expect(metricValue("unique_outbound_ctr", m)).toBe(1.5);
    expect(metricValue("cpc", m)).toBe(4);
    expect(metricValue("hook_rate", m)).toBe(25);
    expect(metricValue("p50_rate", m)).toBe(30);
    expect(metricValue("thruplay_rate", m)).toBe(16);
    expect(metricValue("cost_per_meta_lead", m)).toBe(50);
    expect(metricValue("meta_roas", m)).toBe(3);
    expect(metricValue("show_rate", m)).toBe(60);
    expect(metricValue("cpl", m)).toBe(40);
    expect(metricValue("cost_per_booking", m)).toBe(100);
    expect(metricValue("cac", m)).toBe(500);
    expect(metricValue("true_roas", m)).toBe(4.5);
    expect(formatMetric("revenue", metricValue("revenue", m), m)).toBe("₹4,500");
    expect(formatMetric("true_roas", 4.5, m)).toBe("4.50x");
    expect(formatMetric("hook_rate", 25, m)).toBe("25.0%");
    expect(formatMetric("frequency", 2, m)).toBe("2.00");
    // Nothing to divide by.
    const none = input({ spend: 0, impressions: 0, reach: 0, linkClicks: 0, crm: { ...m.crm, leads: 0, booked: 0, customers: 0 } });
    for (const id of ["cpm", "ctr", "frequency", "cpc", "cpl", "cost_per_booking", "cac", "true_roas", "meta_roas"]) expect(metricValue(id, none)).toBeNull();
    expect(formatMetric("cpl", null, none)).toBe("—");
    // Spend in USD, orders in INR: no true ROAS.
    expect(metricValue("true_roas", input({ currency: "USD" }))).toBeNull();
    expect(metricValue("unknown", m)).toBeNull();
  });

  it("cleans ids from an address or a saved view", () => {
    expect(metricIdsParam("spend,cpl,nope,spend,true_roas")).toEqual(["spend", "cpl", "true_roas"]);
    expect(metricIdsParam("nope")).toBeNull();
    expect(metricIdsParam("")).toBeNull();
    expect(cleanMetricIds(["spend", 3, null, "cpm"])).toEqual(["spend", "cpm"]);
    expect(cleanMetricIds(META_METRICS.map((m) => m.id), 5)).toHaveLength(5);
  });

  it("feeds the Overview cards the CRM's results from Meta ads and the spend group the costs use", () => {
    const crm = {
      model: "first" as const, currency: "INR", leads: 40, leadsFromAds: 25, booked: 12, bookedFromAds: 10, showed: 7, showedFromAds: 6, sales: 5, salesFromAds: 3, customersFromAds: 2,
      revenue: 900000, revenueFromAds: 450000, wonDeals: 2, wonDealsFromAds: 1, wonValue: 200000, wonValueFromAds: 100000,
      noShowsFromAds: 2, newDealsFromAds: 3, newDealValueFromAds: 300000, openDealsFromAds: 1, openValueFromAds: 100000, lostDealsFromAds: 1, lostValueFromAds: 150000,
    };
    const f = adsFunnel(crm, [
      { currency: "USD", spend: 5000, impressions: 1, clicks: 0, linkClicks: 0, metaLeads: 0, metaPurchases: 0, metaPurchaseValue: 0 },
      { currency: "INR", spend: 1000, impressions: 20000, clicks: 400, linkClicks: 250, metaLeads: 20, metaPurchases: 4, metaPurchaseValue: 3000, reach: 10000, outboundClicks: 200, uniqueOutboundClicks: 150, video: { plays3s: 5000, p25: 2500, p50: 1500, p75: 1000, p100: 500, thruplay: 800 } },
    ]);
    const m = adsFunnelInput(f);
    expect(m.currency).toBe("INR");
    expect(m.crm.leads).toBe(25);
    expect(metricValue("cpl", m)).toBe(40);
    expect(metricValue("true_roas", m)).toBe(4.5);
    expect(metricValue("hook_rate", m)).toBe(25);
    expect(metricValue("no_shows", m)).toBe(2);
    expect(metricValue("lost_value", m)).toBe(150000);
    expect(metricValue("no_show_rate", m)).toBe(25);
  });
});

describe("choosing a view", () => {
  const saved = (o: Partial<MetaAdsView>): MetaAdsView => ({ id: "00000000-0000-4000-8000-000000000001", name: "Mine", cards: ["spend", "cpl"], columns: ["spend"], shared: false, isDefault: false, pinned: false, updatedAt: new Date(), ...o });

  it("Standard when nothing is chosen; a preset by its key; a saved view by its id", () => {
    expect(chooseMetaView([], {})).toMatchObject({ kind: "preset", key: "standard", modified: false, layout: { cards: STANDARD_VIEW.cards, columns: STANDARD_VIEW.columns } });
    expect(chooseMetaView([], { view: "creative_testing" })).toMatchObject({ kind: "preset", key: "creative_testing", name: "Creative testing" });
    const v = saved({});
    expect(chooseMetaView([v], { view: v.id })).toMatchObject({ kind: "view", key: v.id, layout: { cards: ["spend", "cpl"], columns: ["spend"] } });
    expect(chooseMetaView([v], { view: "nope" }).key).toBe("standard");
  });

  it("the person's own default before the team's, a chosen preset before either", () => {
    const team = saved({ id: "00000000-0000-4000-8000-000000000002", name: "Team", shared: true, isDefault: true });
    const own = saved({ isDefault: true });
    expect(chooseMetaView([team], {}).key).toBe(team.id);
    expect(chooseMetaView([team, own], {}).key).toBe(own.id);
    expect(chooseMetaView([team, own], { view: "executive" }).key).toBe("executive");
  });

  it("cards and columns from the customise panel replace the view's and mark it changed; empty ones fall back to Standard's", () => {
    const c = chooseMetaView([], { view: "executive", cards: "spend,cpm", cols: "nope" });
    expect(c.layout.cards).toEqual(["spend", "cpm"]);
    expect(c.layout.columns).toEqual(META_VIEW_PRESETS.find((p) => p.key === "executive")!.columns);
    expect(c.modified).toBe(true);
    expect(chooseMetaView([], { cards: STANDARD_VIEW.cards.join(",") }).modified).toBe(false);
    const v = saved({ columns: [] });
    expect(chooseMetaView([v], { view: v.id }).layout.columns).toEqual(STANDARD_VIEW.columns);
  });
});

describe("saved views (RLS)", () => {
  let t: TestDb;
  let owner: string;
  let viewer: string;
  let subA: string;
  const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);

  beforeAll(async () => {
    t = await createTestDb();
    owner = await t.createUser("owner@example.com");
    viewer = await t.createUser("viewer@example.com");
    const agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
    subA = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic A" }));
    await t.admin.insert(subAccountMembers).values({ subAccountId: subA, agencyId, userId: viewer, role: "user", modules: ["meta_ads"] });
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  it("saves, lists, pins, makes default (one per scope), updates and deletes views; shared ones need Meta Ads manage", async () => {
    const team = await as(owner, (tx) => createMetaAdsView(tx, subA, owner, { name: "Team", cards: ["spend", "cpl", "nope"], columns: ["spend"], shared: true, isDefault: true, pinned: true }));
    const other = await as(owner, (tx) => createMetaAdsView(tx, subA, owner, { name: "Calls", cards: ["booked"], columns: [], shared: true }));
    // Making another shared view the default clears the first.
    await as(owner, (tx) => updateMetaAdsView(tx, subA, owner, other, { isDefault: true }));
    let views = await as(owner, (tx) => listMetaAdsViews(tx, subA));
    expect(views.map((v) => [v.name, v.isDefault, v.pinned, v.shared])).toEqual([
      ["Team", false, true, true],
      ["Calls", true, false, true],
    ]);
    expect(views[0]!.cards).toEqual(["spend", "cpl"]);
    // The viewer (Meta Ads, no manage) sees the team's views, saves their own, and can't change the team's.
    await expect(as(viewer, (tx) => createMetaAdsView(tx, subA, viewer, { name: "Shared?", cards: ["spend"], columns: [], shared: true }))).rejects.toThrow(/Connect and change Meta Ads/);
    const mine = await as(viewer, (tx) => createMetaAdsView(tx, subA, viewer, { name: "Mine", cards: ["hook_rate"], columns: ["spend"], isDefault: true }));
    await expect(as(viewer, (tx) => updateMetaAdsView(tx, subA, viewer, team, { name: "Hacked" }))).rejects.toThrow(/Connect and change Meta Ads/);
    await expect(as(viewer, (tx) => deleteMetaAdsView(tx, subA, team))).rejects.toThrow(/Connect and change Meta Ads/);
    views = await as(viewer, (tx) => listMetaAdsViews(tx, subA));
    expect(views.map((v) => v.name)).toEqual(["Team", "Calls", "Mine"]);
    // Their own default wins over the team's.
    expect(chooseMetaView(views, {}).key).toBe(mine);
    expect(chooseMetaView(await as(owner, (tx) => listMetaAdsViews(tx, subA)), {}).key).toBe(other);
    // Nothing to save, a bad name.
    await expect(as(viewer, (tx) => createMetaAdsView(tx, subA, viewer, { name: "Empty", cards: ["nope"], columns: [] }))).rejects.toThrow(/at least one/);
    await expect(as(viewer, (tx) => createMetaAdsView(tx, subA, viewer, { name: " ", cards: ["spend"], columns: [] }))).rejects.toThrow();
    const updated = await as(viewer, (tx) => updateMetaAdsView(tx, subA, viewer, mine, { name: "Hooks", columns: ["spend", "hook_rate"], pinned: true }));
    expect(updated).toMatchObject({ name: "Hooks", cards: ["hook_rate"], columns: ["spend", "hook_rate"], pinned: true, shared: false });
    await as(viewer, (tx) => deleteMetaAdsView(tx, subA, mine));
    expect((await as(viewer, (tx) => listMetaAdsViews(tx, subA))).map((v) => v.name)).toEqual(["Team", "Calls"]);
  });
});
