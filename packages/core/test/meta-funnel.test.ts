import { metaDailyInsights, opportunities, orders, pipelines, pipelineStages, products, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  checkFormula,
  cleanMetricIds,
  createAgency,
  createCalendar,
  createContact,
  createMetaAdsCustomMetric,
  createSubAccount,
  customMetricDef,
  deleteMetaAdsCustomMetric,
  emptyMetaCrm,
  evalCustomMetric,
  evalFormula,
  listMetaAdsCustomMetrics,
  META_CUSTOM_METRIC_TEMPLATES,
  metaBreakdown,
  metaFunnel,
  metaMetricTotals,
  metaStageVariables,
  metricCatalog,
  needsStageCounts,
  parseFormula,
  stageKey,
  updateMetaAdsCustomMetric,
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
  metaAddToCart: 10,
  video: { plays3s: 0, p25: 0, p50: 0, p75: 0, p100: 0, thruplay: 0 },
  crm: { ...emptyMetaCrm(), leads: 25, booked: 10, showed: 6, sales: 2, customers: 2, revenue: 400000, wonDeals: 2, wonValue: 600000, lostValue: 150000, openValue: 50000 },
  ...o,
});

describe("formulas", () => {
  const run = (f: string, vars: Record<string, number | null> = {}) => {
    const p = parseFormula(f);
    if (!p.ok) throw new Error(p.error);
    return evalFormula(p.node, (id) => (id in vars ? vars[id]! : null));
  };

  it("does + - * / with precedence, brackets, unary minus and numbers with separators", () => {
    expect(run("1 + 2 * 3")).toBe(7);
    expect(run("(1 + 2) * 3")).toBe(9);
    expect(run("10 - 4 - 3")).toBe(3);
    expect(run("8 / 2 / 2")).toBe(2);
    expect(run("-(2 + 3) * -2")).toBe(10);
    expect(run("5,000 * 0.5 + .5")).toBe(2500.5);
    expect(run("6 × 2 ÷ 4")).toBe(3);
    expect(run("a - b", { a: 10, b: 4 })).toBe(6);
    expect(parseFormula("(A + b) * a")).toMatchObject({ ok: true, vars: ["a", "b"] });
  });

  it("gives no value for ÷ 0 or a missing metric, and refuses anything but arithmetic", () => {
    expect(run("1 / 0")).toBeNull();
    expect(run("a * 2", { a: null })).toBeNull();
    for (const bad of ["", "1 +", "(1 + 2", "1 + 2)", "2 3", "a.b", "alert(1)", "1 ^ 2", "x = 1", "`x`", "1 + ; 2", "constructor['x']"]) {
      expect(parseFormula(bad).ok, bad).toBe(false);
    }
    expect(parseFormula("((((((((((((((((((((((((((((((((((((((((((1))))))))))))))))))))))))))))))))))))))))))").ok).toBe(false);
    expect(parseFormula("1+".repeat(300) + "1").ok).toBe(false);
  });

  it("only allows catalog metrics and stage variables, never other custom metrics", () => {
    expect(checkFormula("meta_add_to_cart - meta_purchases").ok).toBe(true);
    expect(checkFormula("stage_0a1b2c3d_value * 2").ok).toBe(true);
    expect(checkFormula("spend / nope")).toMatchObject({ ok: false, error: expect.stringContaining("nope") });
    expect(checkFormula("cm_abcdef12 + 1")).toMatchObject({ ok: false, error: expect.stringContaining("custom metric") });
  });
});

describe("custom metrics in the catalog", () => {
  it("works out the leakage templates: percentages as fractions, CRM money in major units, results as the catalog keeps them", () => {
    const m = input();
    const t = (id: string) => META_CUSTOM_METRIC_TEMPLATES.find((x) => x.id === id)!;
    // 10 add to carts - 4 purchases.
    expect(evalCustomMetric(t("abandoned_carts"), m)).toBe(6);
    // 6 × AOV (₹4,000 ÷ 2 = ₹2,000) = ₹12,000 → 1,200,000 minor units.
    expect(evalCustomMetric(t("money_lost_carts"), m)).toBe(1_200_000);
    // (10 booked - 6 showed) × close rate (2 won ÷ 6 showed) × average deal (₹3,000) = ₹4,000.
    expect(evalCustomMetric(t("money_lost_no_shows"), m)).toBeCloseTo(400_000, 6);
    expect(evalCustomMetric(t("money_lost_deals"), m)).toBe(150_000);
    expect(evalCustomMetric(t("unconverted_pipeline"), m)).toBe(200_000);
    // A percent result is a fraction, kept ×100; Meta money and CRM money in different currencies give nothing.
    expect(evalCustomMetric({ formula: "showed / booked", format: "percent" }, m)).toBe(60);
    expect(evalCustomMetric({ formula: "revenue / spend", format: "roas" }, m)).toBe(4);
    expect(evalCustomMetric({ formula: "revenue / spend", format: "roas" }, input({ currency: "USD" }))).toBeNull();
    expect(evalCustomMetric({ formula: "show_rate * 100", format: "decimal" }, m)).toBe(60);
  });

  it("joins the catalog: label, format, sort direction, shown ids, stage variables", () => {
    const custom = [{ key: "cm_carts0001", name: "Money lost on carts", formula: "(meta_add_to_cart - meta_purchases) * aov", format: "crm_money" as const, lowerIsBetter: true, description: "" }];
    const cat = metricCatalog(custom);
    expect(cat.get("cm_carts0001")).toMatchObject({ label: "Money lost on carts", category: "custom", lowerIsBetter: true });
    expect(cat.format("cm_carts0001", cat.value("cm_carts0001", input()), input())).toBe("₹12,000");
    expect(cat.shown(["spend", "cm_carts0001", "cm_gone00001", "spend"])).toEqual(["spend", "cm_carts0001"]);
    expect(cleanMetricIds(["spend", "cm_gone00001", "CM_bad", "nope"])).toEqual(["spend", "cm_gone00001"]);
    expect(customMetricDef({ ...custom[0]!, formula: "1 +" }).value(input())).toBeNull();
    const stage = { ...emptyMetaCrm(), stages: { [stageKey("0A1B2C3D-0000-4000-8000-000000000000")]: { deals: 3, value: 450000 } } };
    expect(evalCustomMetric({ formula: "stage_0a1b2c3d_value / stage_0a1b2c3d", format: "crm_money" }, input({ crm: stage }))).toBe(150000);
    expect(needsStageCounts(["cm_s1234567"], [{ ...custom[0]!, key: "cm_s1234567", formula: "stage_0a1b2c3d" }])).toBe(true);
    expect(needsStageCounts(["cm_carts0001"], custom)).toBe(false);
  });
});

describe("funnel, stage counts and custom metrics (RLS)", () => {
  let t: TestDb;
  let owner: string;
  let viewer: string;
  let agencyId: string;
  let subA: string;
  let stageIds: { new: string; proposal: string; negotiation: string };
  let pipelineId: string;
  const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
  const ALL = { since: "", until: "" };

  beforeAll(async () => {
    t = await createTestDb();
    owner = await t.createUser("owner@example.com");
    viewer = await t.createUser("viewer@example.com");
    agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
    subA = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic A" }));
    await t.admin.insert(subAccountMembers).values({ subAccountId: subA, agencyId, userId: viewer, role: "user", modules: ["meta_ads", "contacts", "calendars", "payments", "opportunities"] });
    const ins = (o: { campaign: string; campaignName: string; adset: string; ad: string; adName: string; spend: number; atc: number; purchases: number }) => ({
      agencyId,
      subAccountId: subA,
      adAccountId: "act_12345",
      date: "2026-12-10",
      campaignId: o.campaign,
      campaignName: o.campaignName,
      adsetId: o.adset,
      adsetName: `Set ${o.adset}`,
      adId: o.ad,
      adName: o.adName,
      currency: "INR",
      spend: String(o.spend),
      impressions: 1000,
      reach: 800,
      clicks: 20,
      inlineLinkClicks: 12,
      addToCart: o.atc,
      metaPurchases: o.purchases,
    });
    await t.admin.insert(metaDailyInsights).values([
      ins({ campaign: "11", campaignName: "Leads", adset: "21", ad: "501", adName: "Reel", spend: 100, atc: 10, purchases: 4 }),
      ins({ campaign: "12", campaignName: "Retarget", adset: "22", ad: "502", adName: "Static", spend: 50, atc: 0, purchases: 0 }),
    ]);

    const scope = { agencyId, subAccountId: subA, userId: owner };
    const contact = async (name: string, fields: Record<string, string>) => {
      const c = await as(owner, (tx) => createContact(tx, scope, { firstName: name }));
      await t.admin.execute(sql`update contacts set custom_fields = custom_fields || ${JSON.stringify(fields)}::jsonb where id = ${c.id}`);
      return c.id;
    };
    // Asha (ad 501) showed, won and paid; Bala (ad 501) didn't show, reached Proposal, lost; Chitra (ad 502) booked, deal open.
    // Dev came from Google: not in any of it.
    const asha = await contact("Asha", { utm_source: "facebook", utm_ad_id: "501" });
    const bala = await contact("Bala", { utm_source: "facebook", utm_ad_id: "501" });
    const chitra = await contact("Chitra", { fbclid: "x1", utm_campaign_id: "12", utm_ad_id: "502" });
    const dev = await contact("Dev", { utm_source: "google" });
    const calendar = await as(owner, (tx) => createCalendar(tx, scope, "Consult"));
    const appt = (contactId: string, status: string, hours: number) =>
      t.admin.execute(sql`insert into appointments (agency_id, sub_account_id, calendar_id, contact_id, starts_at, ends_at, status, source)
        values (${agencyId}, ${subA}, ${calendar}, ${contactId}, now() + make_interval(hours => ${hours}), now() + make_interval(hours => ${hours}) + interval '30 minutes', ${status}, 'booking page')`);
    await appt(asha, "completed", -3);
    await appt(bala, "no_show", -2);
    await appt(chitra, "booked", 5);
    await appt(dev, "completed", -1);

    const [pl] = await t.admin.insert(pipelines).values({ agencyId, subAccountId: subA, name: "Sales" }).returning({ id: pipelines.id });
    pipelineId = pl!.id;
    const stages = await t.admin
      .insert(pipelineStages)
      .values(["New", "Proposal", "Negotiation"].map((name, position) => ({ agencyId, subAccountId: subA, pipelineId, name, position })))
      .returning({ id: pipelineStages.id, name: pipelineStages.name });
    const st = (n: string) => stages.find((s) => s.name === n)!.id;
    stageIds = { new: st("New"), proposal: st("Proposal"), negotiation: st("Negotiation") };
    const deal = async (contactId: string, value: string) => {
      const [d] = await t.admin.insert(opportunities).values({ agencyId, subAccountId: subA, pipelineId, stageId: stageIds.new, contactId, title: "Deal", value }).returning({ id: opportunities.id });
      return d!.id;
    };
    const won = await deal(asha, "1000");
    await t.admin.update(opportunities).set({ stageId: stageIds.negotiation }).where(eq(opportunities.id, won));
    await t.admin.update(opportunities).set({ status: "won" }).where(eq(opportunities.id, won));
    const lost = await deal(bala, "500");
    await t.admin.update(opportunities).set({ stageId: stageIds.proposal }).where(eq(opportunities.id, lost));
    await t.admin.update(opportunities).set({ stageId: stageIds.new, status: "lost" }).where(eq(opportunities.id, lost));
    await deal(chitra, "200");
    await deal(dev, "9999");

    const [p] = await t.admin.insert(products).values({ agencyId, subAccountId: subA, name: "Course", amount: 100000 }).returning({ id: products.id });
    await t.admin.insert(orders).values({ id: randomUUID(), agencyId, subAccountId: subA, productId: p!.id, productName: "Course", contactId: asha, amount: 100000, currency: "INR", provider: "razorpay", providerRef: randomUUID(), status: "paid", paidAt: new Date(), tracking: {} });
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  it("the waterfall: Meta's clicks, the leads from Meta ads, then bookings, shows, stages reached, won and paid", async () => {
    const f = await as(viewer, (tx) => metaFunnel(tx, subA, { ...ALL, model: "first", adAccountIds: ["act_12345"] }));
    expect(f.pipelineId).toBe(pipelineId);
    expect(f.spend).toEqual([{ currency: "INR", amount: 150 }]);
    const step = (key: string) => f.steps.find((s) => s.key === key)!;
    expect(f.steps.map((s) => [s.label, s.count])).toEqual([
      ["Impressions", 2000],
      ["Link clicks", 24],
      ["CRM leads", 3],
      ["Booked", 3],
      ["Showed", 1],
      ["Got a deal", 3],
      ["New", 3],
      ["Proposal", 2],
      ["Negotiation", 1],
      ["Won", 1],
      ["Paid", 1],
    ]);
    expect(step("deals").value).toBe(170000);
    expect(step(`stage:${stageIds.proposal}`)).toMatchObject({ value: 150000, rate: (2 / 3) * 100, dropOff: 1, dropValue: 20000 });
    expect(step("showed")).toMatchObject({ rate: (1 / 3) * 100, dropOff: 2 });
    expect(step("paid").value).toBe(100000);
    expect(f.leakage).toEqual({ noShows: 1, lostDeals: 1, lostValue: 50000, openDeals: 1, openValue: 20000, addToCart: 10, purchases: 4, abandonedCarts: 6 });
    expect(f.options.campaigns.map((c) => c.name)).toEqual(["Leads", "Retarget"]);

    // Narrowed to one campaign; all pipelines (no stages); last touch is the same here.
    const c12 = await as(viewer, (tx) => metaFunnel(tx, subA, { ...ALL, adAccountIds: ["act_12345"], campaignId: "12", pipelineId: "all" }));
    expect(c12.pipelineId).toBeNull();
    expect(c12.steps.map((s) => s.key)).toEqual(["impressions", "link_clicks", "leads", "booked", "showed", "deals", "won", "paid"]);
    expect(c12.steps.find((s) => s.key === "leads")!.count).toBe(1);
    expect(c12.spend[0]!.amount).toBe(50);
    expect(c12.filter.campaign).toMatchObject({ id: "12", name: "Retarget" });
    const ad = await as(viewer, (tx) => metaFunnel(tx, subA, { ...ALL, adAccountIds: ["act_12345"], adId: "501" }));
    expect(ad.steps.find((s) => s.key === "leads")!.count).toBe(2);
  });

  it("feeds the catalog's new CRM metrics and stage variables to the cards and the drill-down", async () => {
    const m = await as(viewer, (tx) => metaMetricTotals(tx, subA, ALL, "first", { stages: true }));
    expect(m.metaAddToCart).toBe(10);
    expect(m.crm).toMatchObject({ noShows: 1, newDeals: 3, newDealValue: 170000, openDeals: 1, openValue: 20000, lostDeals: 1, lostValue: 50000, wonDeals: 1, wonValue: 100000 });
    expect(m.crm.stages![stageKey(stageIds.proposal)]).toEqual({ deals: 2, value: 150000 });
    const b = await as(viewer, (tx) => metaBreakdown(tx, subA, { ...ALL, level: "campaign", stages: true }));
    const leads = b.rows.find((r) => r.id === "11")!;
    expect(leads.metaAddToCart).toBe(10);
    expect(leads.crm).toMatchObject({ noShows: 1, newDeals: 2, lostDeals: 1, lostValue: 50000 });
    expect(leads.crm.stages![stageKey(stageIds.negotiation)]).toEqual({ deals: 1, value: 100000 });
    const vars = await as(viewer, (tx) => metaStageVariables(tx, subA));
    expect(vars.filter((v) => v.pipelineId === pipelineId).map((v) => [v.stage, v.variable])).toEqual([
      ["New", `stage_${stageKey(stageIds.new)}`],
      ["Proposal", `stage_${stageKey(stageIds.proposal)}`],
      ["Negotiation", `stage_${stageKey(stageIds.negotiation)}`],
    ]);
  });

  it("saves custom metrics (formula checked), sorts the drill-down by one; shared ones need Meta Ads manage", async () => {
    await expect(as(owner, (tx) => createMetaAdsCustomMetric(tx, subA, owner, { name: "Bad", formula: "spend / nope" }))).rejects.toThrow(/nope/);
    await expect(as(owner, (tx) => createMetaAdsCustomMetric(tx, subA, owner, { name: "Bad", formula: "spend", format: "html" }))).rejects.toThrow(/format/);
    const carts = await as(owner, (tx) => createMetaAdsCustomMetric(tx, subA, owner, { name: "Abandoned carts", formula: "meta_add_to_cart - meta_purchases", lowerIsBetter: true, shared: true }));
    expect(carts.key).toMatch(/^cm_[a-z0-9]{10}$/);
    await expect(as(viewer, (tx) => createMetaAdsCustomMetric(tx, subA, viewer, { name: "Team?", formula: "spend", shared: true }))).rejects.toThrow(/Connect and change Meta Ads/);
    const mine = await as(viewer, (tx) => createMetaAdsCustomMetric(tx, subA, viewer, { name: "Lost pipeline", formula: `stage_${stageKey(stageIds.proposal)}_value - won_value`, format: "crm_money" }));
    await expect(as(viewer, (tx) => updateMetaAdsCustomMetric(tx, subA, carts.key, { name: "Hacked" }))).rejects.toThrow(/Connect and change Meta Ads/);
    await expect(as(viewer, (tx) => deleteMetaAdsCustomMetric(tx, subA, carts.id))).rejects.toThrow(/Connect and change Meta Ads/);
    expect((await as(viewer, (tx) => listMetaAdsCustomMetrics(tx, subA))).map((c) => [c.name, c.shared])).toEqual([
      ["Abandoned carts", true],
      ["Lost pipeline", false],
    ]);
    expect((await as(owner, (tx) => listMetaAdsCustomMetrics(tx, subA))).map((c) => c.name)).toEqual(["Abandoned carts"]);
    const updated = await as(viewer, (tx) => updateMetaAdsCustomMetric(tx, subA, mine.key, { formula: `stage_${stageKey(stageIds.proposal)}_value`, description: "Reached a proposal" }));
    expect(updated).toMatchObject({ key: mine.key, description: "Reached a proposal" });
    // Value: ₹1,500 of deals reached Proposal → 150,000 minor units.
    const m = await as(viewer, (tx) => metaMetricTotals(tx, subA, ALL, "first", { stages: true }));
    expect(metricCatalog([updated]).value(mine.key, m)).toBe(150000);
    // Sorting by a custom metric (lower is better: fewest abandoned carts first).
    const b = await as(viewer, (tx) => metaBreakdown(tx, subA, { ...ALL, level: "campaign", sort: carts.key, custom: [carts] }));
    expect(b.rows.map((r) => r.id)).toEqual(["12", "11"]);
    await as(viewer, (tx) => deleteMetaAdsCustomMetric(tx, subA, mine.id));
    expect((await as(viewer, (tx) => listMetaAdsCustomMetrics(tx, subA))).map((c) => c.name)).toEqual(["Abandoned carts"]);
  });
});
