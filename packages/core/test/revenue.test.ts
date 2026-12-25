import { withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createCourse,
  createSubAccount,
  expectedCharges,
  listProducts,
  monthlyValue,
  parseRevenueRange,
  planSummary,
  productRole,
  rangeMonths,
  rangeQuery,
  revenueOrdersCsvRows,
  setProductSalesRole,
  subAccountRevenue,
  type PlanRow,
} from "../src";

// 12:00 in India on 3 December 2026.
const NOW = new Date("2026-12-03T06:30:00Z");
const at = (iso: string) => new Date(iso);

describe("revenue date ranges (India time)", () => {
  it("presets, the previous period and the instants they cover", () => {
    const r = parseRevenueRange({ range: "30d" }, NOW);
    expect(r).toMatchObject({ preset: "30d", fromDay: "2026-11-04", toDay: "2026-12-03", label: "Last 30 days" });
    expect(r.from.toISOString()).toBe("2026-11-03T18:30:00.000Z");
    expect(r.to.toISOString()).toBe("2026-12-03T18:30:00.000Z");
    expect(r.previous).toMatchObject({ fromDay: "2026-10-05", toDay: "2026-11-03" });
    expect(parseRevenueRange({ range: "7d" }, NOW)).toMatchObject({ fromDay: "2026-11-27", toDay: "2026-12-03" });
    expect(parseRevenueRange({ range: "this_month" }, NOW)).toMatchObject({ fromDay: "2026-12-01", toDay: "2026-12-03" });
    expect(parseRevenueRange({ range: "last_month" }, NOW)).toMatchObject({ fromDay: "2026-11-01", toDay: "2026-11-30", previous: { fromDay: "2026-10-02", toDay: "2026-10-31" } });
    expect(parseRevenueRange({ range: "12m" }, NOW)).toMatchObject({ fromDay: "2026-01-01", toDay: "2026-12-03" });
    expect(parseRevenueRange({ range: "this_fy" }, NOW)).toMatchObject({ fromDay: "2026-04-01", toDay: "2026-12-03" });
    expect(parseRevenueRange({ range: "last_fy" }, NOW)).toMatchObject({ fromDay: "2025-04-01", toDay: "2026-03-31" });
    // Before April the financial year started the year before.
    expect(parseRevenueRange({ range: "this_fy" }, at("2027-02-10T06:00:00Z"))).toMatchObject({ fromDay: "2026-04-01" });
  });

  it("uses the India date near midnight UTC", () => {
    // 00:30 on 1 December in India is still 30 November in UTC.
    expect(parseRevenueRange({ range: "this_month" }, at("2026-11-30T19:00:00Z"))).toMatchObject({ fromDay: "2026-12-01", toDay: "2026-12-01" });
  });

  it("custom ranges: swapped, clamped to today and to 3 years; junk falls back to 30 days", () => {
    expect(parseRevenueRange({ from: "2026-06-30", to: "2026-04-01" }, NOW)).toMatchObject({ preset: "custom", fromDay: "2026-04-01", toDay: "2026-06-30" });
    expect(parseRevenueRange({ from: "2026-11-01", to: "2027-05-01" }, NOW)).toMatchObject({ fromDay: "2026-11-01", toDay: "2026-12-03" });
    expect(parseRevenueRange({ from: "2010-01-01", to: "2026-12-01" }, NOW).fromDay).toBe("2023-11-29");
    expect(parseRevenueRange({ from: "2026-02-31", to: "2026-03-10" }, NOW).preset).toBe("30d");
    expect(parseRevenueRange({ range: "forever" }, NOW).preset).toBe("30d");
    expect(parseRevenueRange({ from: "'; drop table", to: "x" }, NOW).preset).toBe("30d");
    const c = parseRevenueRange({ from: "2026-04-01", to: "2026-06-30" }, NOW);
    expect(c.label).toContain("2026");
    expect(rangeQuery(c)).toBe("from=2026-04-01&to=2026-06-30");
    expect(rangeQuery(parseRevenueRange({ range: "90d" }, NOW))).toBe("range=90d");
  });

  it("month buckets: at least 6, at most 36", () => {
    expect(rangeMonths({ fromDay: "2026-12-01", toDay: "2026-12-03" })).toEqual(["2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"]);
    expect(rangeMonths({ fromDay: "2026-04-01", toDay: "2027-03-31" })).toHaveLength(12);
    expect(rangeMonths({ fromDay: "2026-11-04", toDay: "2026-12-03" })).toHaveLength(6);
    expect(rangeMonths({ fromDay: "2020-01-01", toDay: "2026-12-03" })).toHaveLength(36);
  });
});

describe("plan maths", () => {
  it("monthly value of a plan", () => {
    expect(monthlyValue(120000, "year", 1)).toBe(10000);
    expect(monthlyValue(30000, "month", 3)).toBe(10000);
    expect(Math.round(monthlyValue(1200, "week", 1))).toBe(5200);
  });

  it("expected charges stop at the instalments left and skip plans that won't renew", () => {
    const base = { amount: 1000, interval: "month", intervalCount: 1, nextChargeAt: at("2026-12-15T00:00:00Z"), chargesLeft: null, ending: false };
    expect(expectedCharges(base, NOW, at("2027-03-03T00:00:00Z")).map((d) => d.toISOString().slice(0, 10))).toEqual(["2026-12-15", "2027-01-15", "2027-02-15"]);
    expect(expectedCharges({ ...base, chargesLeft: 2 }, NOW, at("2027-06-01T00:00:00Z"))).toHaveLength(2);
    expect(expectedCharges({ ...base, ending: true }, NOW, at("2027-06-01T00:00:00Z"))).toEqual([]);
  });

  it("sales role: set on the product first, then worked out", () => {
    const used = { l1: new Set(["p-l1"]), bumps: new Set(["p-bump"]) };
    const p = { salesRole: null, courseId: null, billing: "one_time" };
    expect(productRole({ ...p, id: "p-l1" }, used)).toBe("l1");
    expect(productRole({ ...p, id: "p-bump" }, used)).toBe("bump");
    expect(productRole({ ...p, id: "p-bump", salesRole: "upsell" }, used)).toBe("upsell");
    expect(productRole({ ...p, id: "x", billing: "subscription" }, used)).toBe("subscription");
    expect(productRole({ ...p, id: "x", courseId: "c" }, used)).toBe("course");
    expect(productRole({ ...p, id: "x" }, used)).toBe("other");
  });

  it("plan summary: MRR, trials, failing, churn and pending instalments", () => {
    const plan = (o: Partial<PlanRow>): PlanRow => ({
      id: Math.random().toString(36),
      status: "active",
      amount: 100000,
      interval: "month",
      intervalCount: 1,
      totalCount: null,
      paidCount: 2,
      trialEndsAt: null,
      currentPeriodEnd: at("2026-12-15T00:00:00Z"),
      cancelAtPeriodEnd: false,
      endedAt: null,
      productName: "Club",
      contactId: null,
      buyer: "A",
      email: null,
      ...o,
    });
    const range = parseRevenueRange({ range: "30d" }, NOW);
    const s = planSummary(
      [
        plan({}),
        plan({ paidCount: 0, trialEndsAt: at("2026-12-10T00:00:00Z") }),
        plan({ cancelAtPeriodEnd: true }),
        plan({ status: "past_due", amount: 1200000, interval: "year" }),
        plan({ status: "cancelled", amount: 50000, endedAt: at("2026-11-30T00:00:00Z") }),
        plan({ status: "cancelled", endedAt: at("2026-09-01T00:00:00Z") }),
        plan({ totalCount: 3, paidCount: 1, currentPeriodEnd: at("2026-12-20T00:00:00Z") }),
      ],
      range,
      NOW,
    );
    expect(s).toMatchObject({ mrr: 100000, arr: 1200000, trialMrr: 100000, activeSubscriptions: 2, activeTrials: 1, instalmentPlans: 1, pendingInstalments: 200000 });
    expect(s.stopped).toMatchObject({ cancelled: 1, failing: 1, lostMrr: 50000, atRiskMrr: 100000 });
    // 1 cancelled out of 2 paying + 1 cancelled.
    expect(s.stopped.churnRate).toBe(33.3);
    expect(s.renewals.map((r) => r.kind)).toEqual(["trial ends", "renewal", "instalment"]);
  });
});

describe("client account revenue (database, RLS)", () => {
  let t: TestDb;
  let owner: string;
  let stranger: string;
  let agencyId: string;
  let subAccountId: string;
  const ids: Record<string, string> = {};
  const as = <T>(fn: (tx: UserTx) => Promise<T>, sub = owner) => withUser(t.admin, { sub }, fn);
  let ref = 0;

  async function product(name: string, amount: number, extra: { courseId?: string; billing?: string; bump?: string } = {}) {
    const [row] = await t.admin.execute<{ id: string }>(sql`
      insert into products (agency_id, sub_account_id, name, amount, course_id, billing, billing_interval, billing_interval_count, bump_product_id)
      values (${agencyId}, ${subAccountId}, ${name}, ${amount}, ${extra.courseId ?? null}, ${extra.billing ?? "one_time"},
        ${extra.billing === "subscription" ? "month" : null}, ${extra.billing === "subscription" ? 1 : null}, ${extra.bump ?? null}) returning id`);
    return row!.id;
  }
  async function order(o: { product: string; name: string; amount: number; paidAt?: string; status?: string; bump?: string; bumpAmount?: number; tax?: number; sub?: string; seq?: number; currency?: string }) {
    const [row] = await t.admin.execute<{ id: string }>(sql`
      insert into orders (id, agency_id, sub_account_id, product_id, product_name, amount, currency, provider, provider_ref, status, paid_at, bump_product_id, bump_amount, tax_amount, subscription_id, subscription_seq, customer)
      values (gen_random_uuid(), ${agencyId}, ${subAccountId}, ${o.product}, ${o.name}, ${o.amount}, ${o.currency ?? "INR"}, 'razorpay', ${`ref_${++ref}`}, ${o.status ?? "paid"},
        ${o.paidAt ?? null}::timestamptz, ${o.bump ?? null}, ${o.bumpAmount ?? 0}, ${o.tax ?? 0}, ${o.sub ?? null}, ${o.seq ?? null}, ${JSON.stringify({ name: "Ravi Kumar", email: "ravi@buyer.test" })}::jsonb)
      returning id`);
    return row!.id;
  }
  async function plan(p: { name: string; status: string; amount: number; interval?: string; total?: number; paid?: number; trialEnds?: string; periodEnd?: string; cancelAtEnd?: boolean; ended?: string }) {
    const [row] = await t.admin.execute<{ id: string }>(sql`
      insert into subscriptions (id, agency_id, sub_account_id, product_id, product_name, provider, provider_ref, billing, status, amount, currency, interval, interval_count, total_count, paid_count, trial_ends_at, current_period_end, cancel_at_period_end, ended_at, customer)
      values (gen_random_uuid(), ${agencyId}, ${subAccountId}, ${ids.membership!}, ${p.name}, 'razorpay', ${`sub_${++ref}`}, ${p.total ? "instalments" : "subscription"}, ${p.status}, ${p.amount}, 'INR', ${p.interval ?? "month"}, 1,
        ${p.total ?? null}, ${p.paid ?? 0}, ${p.trialEnds ?? null}::timestamptz, ${p.periodEnd ?? null}::timestamptz, ${p.cancelAtEnd ?? false}, ${p.ended ?? null}::timestamptz,
        ${JSON.stringify({ name: `Buyer ${p.name}` })}::jsonb)
      returning id`);
    return row!.id;
  }

  beforeAll(async () => {
    t = await createTestDb();
    owner = await t.createUser("owner@example.com");
    stranger = await t.createUser("stranger@example.com");
    agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
    subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Yoga Co" }));
    const other = await as((tx) => createAgency(tx, { name: "Other", slug: "other" }), stranger);
    await as((tx) => createSubAccount(tx, { agencyId: other, name: "Other Co" }), stranger);
    const courseId = await as((tx) => createCourse(tx, { agencyId, subAccountId, userId: owner }, "Yoga basics"));
    ids.workbook = await product("Workbook", 50000);
    ids.course = await product("Yoga course", 200000, { courseId, bump: ids.workbook });
    ids.l1 = await product("Starter guide", 49900);
    ids.membership = await product("Membership", 99900, { billing: "subscription" });

    // In the last 30 days (4 Nov to 3 Dec, India time).
    ids.orderA = await order({ product: ids.course, name: "Yoga course", amount: 250000, paidAt: "2026-11-20T10:00:00Z", bump: ids.workbook, bumpAmount: 50000, tax: 38136 });
    await order({ product: ids.l1, name: "Starter guide", amount: 49900, paidAt: "2026-11-10T10:00:00Z" });
    // 00:10 on 4 November in India: inside the range although it's 3 November in UTC.
    await order({ product: ids.l1, name: "Starter guide", amount: 49900, paidAt: "2026-11-03T18:40:00Z" });
    ids.s1 = await plan({ name: "Membership", status: "active", amount: 99900, paid: 2, periodEnd: "2026-12-15T00:00:00Z" });
    ids.s3 = await plan({ name: "Membership", status: "cancelled", amount: 49900, paid: 1, ended: "2026-11-30T00:00:00Z" });
    await order({ product: ids.membership, name: "Membership", amount: 99900, paidAt: "2026-11-15T10:00:00Z", sub: ids.s1, seq: 2 });
    await order({ product: ids.membership, name: "Membership", amount: 49900, paidAt: "2026-11-06T10:00:00Z", sub: ids.s3, seq: 1 });
    // Not counted: pending, failed, another currency.
    await order({ product: ids.l1, name: "Starter guide", amount: 49900, status: "pending" });
    await order({ product: ids.l1, name: "Starter guide", amount: 49900, status: "failed" });
    await order({ product: ids.l1, name: "Starter guide", amount: 2000, currency: "USD", paidAt: "2026-11-12T10:00:00Z" });
    // The previous period (5 Oct to 3 Nov): 23:50 on 3 November in India.
    await order({ product: ids.l1, name: "Starter guide", amount: 49900, paidAt: "2026-11-03T18:20:00Z" });
    await order({ product: ids.membership, name: "Membership", amount: 99900, paidAt: "2026-10-15T10:00:00Z", sub: ids.s1, seq: 1 });

    // A ₹500 refund on order A (and one that failed).
    await t.admin.execute(sql`update orders set refunded_amount = 50000 where id = ${ids.orderA}`);
    await t.admin.execute(sql`insert into refunds (id, agency_id, sub_account_id, order_id, amount, currency, source, status, created_at) values
      (gen_random_uuid(), ${agencyId}, ${subAccountId}, ${ids.orderA}, 50000, 'INR', 'provider', 'succeeded', '2026-11-25T10:00:00Z'),
      (gen_random_uuid(), ${agencyId}, ${subAccountId}, ${ids.orderA}, 10000, 'INR', 'provider', 'failed', '2026-11-26T10:00:00Z')`);

    await plan({ name: "Membership", status: "active", amount: 99900, trialEnds: "2026-12-10T00:00:00Z" });
    await plan({ name: "Membership", status: "past_due", amount: 1200000, interval: "year", paid: 1 });
    await plan({ name: "Coaching", status: "active", amount: 100000, total: 3, paid: 1, periodEnd: "2026-12-20T00:00:00Z" });
    await plan({ name: "Membership", status: "active", amount: 29900, paid: 3, periodEnd: "2026-12-12T00:00:00Z", cancelAtEnd: true });
  });

  afterAll(async () => {
    await t?.cleanup();
  });

  it("totals, the previous period, month on month, products and roles", async () => {
    await as((tx) => setProductSalesRole(tx, subAccountId, ids.l1!, "l1"));
    const r = await as((tx) => subAccountRevenue(tx, subAccountId, parseRevenueRange({ range: "30d" }, NOW), NOW));
    expect(r.currency).toBe("INR");
    expect(r.otherCurrencies).toEqual(["USD"]);
    expect(r.totals).toMatchObject({
      orders: 5,
      gross: 499600,
      gst: 38136,
      oneTime: 349800,
      recurring: 149800,
      firstCharges: 49900,
      subscriptionsSold: 1,
      renewals: 1,
      refunds: 50000,
      refundCount: 1,
      net: 449600,
      netOfGst: 499600 - 38136 - 50000,
      coursesSold: 1,
    });
    expect(r.previous).toMatchObject({ orders: 2, gross: 149800, net: 149800 });
    expect(r.changes.gross).toBe(234);

    const nov = r.monthly.find((m) => m.month === "2026-11")!;
    // November (India time) also has the order at 23:50 on 3 November, which is in the previous period.
    expect(nov).toMatchObject({ gross: 549500, refunds: 50000, net: 499500, orders: 6, oneTime: 399700, recurring: 149800 });
    expect(r.monthly.find((m) => m.month === "2026-10")).toMatchObject({ gross: 99900 });
    expect(r.monthly.at(-1)!.month).toBe("2026-12");

    const line = (name: string, role: string) => r.products.find((p) => p.name === name && p.role === role);
    expect(line("Yoga course", "course")).toMatchObject({ units: 1, revenue: 200000, refunds: 50000 });
    expect(line("Workbook", "bump")).toMatchObject({ units: 1, revenue: 50000, refunds: 0 });
    expect(line("Starter guide", "l1")).toMatchObject({ units: 2, revenue: 99800 });
    expect(line("Membership", "subscription")).toMatchObject({ units: 2, revenue: 149800 });
    expect(r.roles.map((x) => x.role).sort()).toEqual(["bump", "course", "l1", "subscription"]);
  });

  it("subscriptions: MRR, trials, renewals, expected revenue and churn", async () => {
    const { plans } = await as((tx) => subAccountRevenue(tx, subAccountId, parseRevenueRange({ range: "30d" }, NOW), NOW));
    expect(plans).toMatchObject({ mrr: 99900, trialMrr: 99900, activeSubscriptions: 2, activeTrials: 1, instalmentPlans: 1, pendingInstalments: 200000 });
    expect(plans.renewals.map((x) => [x.at.toISOString().slice(0, 10), x.kind, x.amount])).toEqual([
      ["2026-12-10", "trial ends", 99900],
      ["2026-12-15", "renewal", 99900],
      ["2026-12-20", "instalment", 100000],
    ]);
    expect(plans.renewals[0]!.buyer).toBe("Buyer Membership");
    expect(plans.expected).toEqual({ d30: 299800, d60: 599600, d90: 799400 });
    expect(plans.stopped).toMatchObject({ cancelled: 1, failing: 1, lostMrr: 49900, atRiskMrr: 100000 });
  });

  it("CSV of paid orders in India time", async () => {
    const rows = await as((tx) => revenueOrdersCsvRows(tx, subAccountId, parseRevenueRange({ range: "30d" }, NOW)));
    expect(rows[0]![0]).toBe("Paid (IST)");
    expect(rows).toHaveLength(1 + 6); // 5 INR orders and the USD one
    const a = rows.find((r) => r[3] === "Yoga course")!;
    expect(a).toEqual(["2026-11-20 15:30", "Ravi Kumar", "ravi@buyer.test", "Yoga course", "Workbook", "One-time", "INR", "2500.00", "500.00", "381.36", "500.00", "Partly refunded"]);
    expect(rows.find((r) => r[0] === "2026-11-04 00:10")).toBeTruthy();
    expect(rows.find((r) => r[5] === "Subscription: payment 2")).toBeTruthy();
  });

  it("another agency's user sees nothing and can't change a product's role", async () => {
    const r = await as((tx) => subAccountRevenue(tx, subAccountId, parseRevenueRange({ range: "30d" }, NOW), NOW), stranger);
    expect(r.totals).toMatchObject({ orders: 0, gross: 0, refunds: 0 });
    expect(r.products).toEqual([]);
    expect(r.plans).toMatchObject({ mrr: 0, activeTrials: 0, renewals: [] });
    expect(await as((tx) => revenueOrdersCsvRows(tx, subAccountId, parseRevenueRange({ range: "30d" }, NOW)), stranger)).toHaveLength(1);
    await expect(as((tx) => setProductSalesRole(tx, subAccountId, ids.l1!, "upsell"), stranger)).rejects.toThrow("You need permission to manage payments to change products");
    const own = await as((tx) => listProducts(tx, subAccountId));
    expect(own.find((p) => p.id === ids.l1)?.salesRole).toBe("l1");
  });

  it("only known sales roles are saved", async () => {
    await expect(as((tx) => setProductSalesRole(tx, subAccountId, ids.l1!, "bogus"))).rejects.toThrow();
    const err = await t.admin.execute(sql`update products set sales_role = 'bogus' where id = ${ids.l1}`).then(() => null, (e: { cause?: { message?: string } }) => e.cause?.message ?? "");
    expect(err).toMatch(/products_sales_role_check/);
    await as((tx) => setProductSalesRole(tx, subAccountId, ids.l1!, ""));
    expect((await as((tx) => listProducts(tx, subAccountId))).find((p) => p.id === ids.l1)?.salesRole).toBeNull();
  });
});
