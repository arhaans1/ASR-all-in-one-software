import { withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { agencyReport, agencySaasRevenue, createAgency, createSubAccount, parseRevenueRange, revenueOrdersCsvRows, saasScope } from "../src";

// 12:00 in India on 3 December 2026; "last 30 days" is 4 November to 3 December.
const NOW = new Date("2026-12-03T06:30:00Z");
const RANGE = parseRevenueRange({ range: "30d" }, NOW);

let t: TestDb;
let owner: string;
let stranger: string;
let agencyId: string;
let internalId: string;
let clientA: string;
let clientB: string;
let clientC: string;
let planStarter: string;
let planPro: string;
let saasProduct: string;
let otherProduct: string;
let ref = 0;
const as = <T>(fn: (tx: UserTx) => Promise<T>, sub = owner) => withUser(t.admin, { sub }, fn);

async function order(sub: string, product: string, name: string, amount: number, paidAt: string, extra: { subscription?: string; seq?: number } = {}) {
  await t.admin.execute(sql`
    insert into orders (id, agency_id, sub_account_id, product_id, product_name, amount, currency, provider, provider_ref, status, paid_at, subscription_id, subscription_seq)
    values (gen_random_uuid(), ${agencyId}, ${sub}, ${product}, ${name}, ${amount}, 'INR', 'razorpay', ${`saas_${++ref}`}, 'paid', ${paidAt}::timestamptz, ${extra.subscription ?? null}, ${extra.seq ?? null})`);
}
async function plan(product: string, status: string, amount: number, o: { paid?: number; trialEnds?: string; periodEnd?: string; ended?: string } = {}) {
  const [row] = await t.admin.execute<{ id: string }>(sql`
    insert into subscriptions (id, agency_id, sub_account_id, product_id, product_name, provider, provider_ref, billing, status, amount, currency, interval, interval_count, paid_count, trial_ends_at, current_period_end, ended_at)
    values (gen_random_uuid(), ${agencyId}, ${internalId}, ${product}, 'Pro plan', 'razorpay', ${`saas_sub_${++ref}`}, 'subscription', ${status}, ${amount}, 'INR', 'month', 1,
      ${o.paid ?? 0}, ${o.trialEnds ?? null}::timestamptz, ${o.periodEnd ?? null}::timestamptz, ${o.ended ?? null}::timestamptz)
    returning id`);
  return row!.id;
}

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  stranger = await t.createUser("stranger@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  internalId = await as((tx) => createSubAccount(tx, { agencyId, name: "ASR workspace" }));
  clientA = await as((tx) => createSubAccount(tx, { agencyId, name: "Clinic A" }));
  clientB = await as((tx) => createSubAccount(tx, { agencyId, name: "Clinic B" }));
  clientC = await as((tx) => createSubAccount(tx, { agencyId, name: "Clinic C" }));
  const other = await as((tx) => createAgency(tx, { name: "Other", slug: "other" }), stranger);
  await as((tx) => createSubAccount(tx, { agencyId: other, name: "Other Co" }), stranger);

  await t.admin.execute(sql`update sub_accounts set kind = 'internal' where id = ${internalId}`);
  [planStarter, planPro] = (
    await t.admin.execute<{ id: string }>(sql`insert into plans (level, agency_id, name, price) values ('sub_account', ${agencyId}, 'Starter', 99900), ('sub_account', ${agencyId}, 'Pro', 299900) returning id`)
  ).map((r) => r.id) as [string, string];
  [saasProduct, otherProduct] = (
    await t.admin.execute<{ id: string }>(sql`
      insert into products (agency_id, sub_account_id, name, amount, billing, billing_interval, billing_interval_count, saas_plan_id) values
        (${agencyId}, ${internalId}, 'Pro plan', 299900, 'subscription', 'month', 1, ${planPro}),
        (${agencyId}, ${internalId}, 'Agency ebook', 49900, 'one_time', null, null, null)
      returning id`)
  ).map((r) => r.id) as [string, string];
  const clientProduct = (await t.admin.execute<{ id: string }>(sql`insert into products (agency_id, sub_account_id, name, amount) values (${agencyId}, ${clientA}, 'Clinic course', 99900) returning id`))[0]!.id;

  // Client plan sales in the last 30 days: a first payment and a renewal.
  const pro1 = await plan(saasProduct, "active", 299900, { paid: 2, periodEnd: "2026-12-20T00:00:00Z" });
  const pro2 = await plan(saasProduct, "cancelled", 299900, { paid: 1, ended: "2026-11-28T00:00:00Z" });
  await plan(saasProduct, "active", 299900, { trialEnds: "2026-12-08T00:00:00Z" });
  await plan(saasProduct, "past_due", 299900, { paid: 3 });
  await order(internalId, saasProduct, "Pro plan", 299900, "2026-11-20T10:00:00Z", { subscription: pro1, seq: 2 });
  await order(internalId, saasProduct, "Pro plan", 299900, "2026-11-05T10:00:00Z", { subscription: pro2, seq: 1 });
  // Previous period.
  await order(internalId, saasProduct, "Pro plan", 299900, "2026-10-20T10:00:00Z", { subscription: pro1, seq: 1 });
  // Not SaaS income: the agency's other product, and a client's own sale.
  await order(internalId, otherProduct, "Agency ebook", 49900, "2026-11-12T10:00:00Z");
  await order(clientA, clientProduct, "Clinic course", 99900, "2026-11-12T10:00:00Z");

  // Client accounts: plans, pauses, and how they were made.
  await t.admin.execute(sql`update sub_accounts set plan_id = ${planPro}, billing_subscription_id = ${pro1} where id = ${clientA}`);
  await t.admin.execute(sql`update sub_accounts set plan_id = ${planPro}, billing_subscription_id = ${pro2}, billing_paused_at = '2026-11-28T00:00:00Z', billing_pause_reason = 'cancelled' where id = ${clientB}`);
  await t.admin.execute(sql`update sub_accounts set plan_id = ${planStarter}, billing_paused_at = '2026-12-09T00:00:00Z', billing_pause_reason = 'payment_failed' where id = ${clientC}`);
  // Fixed dates, so the counts don't depend on when the test runs (RANGE is the 30 days to NOW).
  await t.admin.execute(sql`update sub_accounts set created_at = '2026-11-15T00:00:00Z' where id in (${clientA}, ${clientB})`);
  await t.admin.execute(sql`update sub_accounts set created_at = '2026-09-01T00:00:00Z' where id = ${clientC}`);
  await t.admin.execute(sql`
    insert into client_onboardings (agency_id, sub_account_id, source, source_ref, plan_id, status, created_at) values
      (${agencyId}, ${clientA}, 'checkout', 'subscription:a', ${planPro}, 'created', '2026-11-20T10:00:00Z'),
      (${agencyId}, ${clientB}, 'checkout', 'subscription:b', ${planPro}, 'created', '2026-10-25T10:00:00Z'),
      (${agencyId}, null, 'checkout', 'order:dup', ${planPro}, 'duplicate', '2026-11-21T10:00:00Z'),
      (${agencyId}, ${clientC}, 'manual', 'manual:c', ${planStarter}, 'created', '2026-11-22T10:00:00Z')`);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("agency SaaS income", () => {
  it("counts only products that sell a client plan, in the agency's own workspace", async () => {
    const r = await as((tx) => agencySaasRevenue(tx, agencyId, RANGE, NOW));
    expect(r.totals).toMatchObject({ orders: 2, gross: 599800, recurring: 599800, oneTime: 0, subscriptionsSold: 1, renewals: 1, net: 599800 });
    expect(r.previous).toMatchObject({ orders: 1, gross: 299900 });
    expect(r.products.map((p) => [p.name, p.units, p.revenue])).toEqual([["Pro plan", 2, 599800]]);
    const csv = await as((tx) => revenueOrdersCsvRows(tx, saasScope(agencyId), RANGE));
    expect(csv.slice(1).map((row) => row[3])).toEqual(["Pro plan", "Pro plan"]);
  });

  it("client plans: MRR, trials, failing, churn, paused accounts and accounts sold", async () => {
    const r = await as((tx) => agencySaasRevenue(tx, agencyId, RANGE, NOW));
    expect(r.plans).toMatchObject({ mrr: 299900, arr: 299900 * 12, trialMrr: 299900, activeSubscriptions: 1, activeTrials: 1 });
    expect(r.plans.stopped).toMatchObject({ cancelled: 1, failing: 1, lostMrr: 299900, atRiskMrr: 299900 });
    expect(r.plans.expected.d30).toBe(299900 * 2); // the renewal on 20 Dec and the trial ending on 8 Dec
    // The internal workspace isn't a client account; clinic C was made in September.
    expect(r.clients).toMatchObject({ total: 3, new: 2, sold: 1, previousSold: 1, paused: 1, inGrace: 1, onSubscription: 2 });
    expect(r.byPlan).toEqual([
      { name: "Pro", accounts: 2, paused: 1 },
      { name: "Starter", accounts: 1, paused: 0 },
    ]);
    expect(r.paused.map((x) => [x.name, x.reason, x.upcoming])).toEqual([
      ["Clinic C", "payment_failed", true],
      ["Clinic B", "cancelled", false],
    ]);
  });

  it("another agency's user sees none of it", async () => {
    const r = await as((tx) => agencySaasRevenue(tx, agencyId, RANGE, NOW), stranger);
    expect(r.totals).toMatchObject({ orders: 0, gross: 0 });
    expect(r.clients).toMatchObject({ total: 0, sold: 0, paused: 0 });
    expect(r.byPlan).toEqual([]);
    expect(r.paused).toEqual([]);
    expect(r.plans).toMatchObject({ mrr: 0, activeTrials: 0 });
    expect(await as((tx) => revenueOrdersCsvRows(tx, saasScope(agencyId), RANGE), stranger)).toHaveLength(1);
  });
});

describe("clients report with a date range", () => {
  it("counts sales inside the chosen range only", async () => {
    const rows = await as((tx) => agencyReport(tx, agencyId, { from: RANGE.from, to: RANGE.to }));
    expect(rows.find((r) => r.subAccountId === clientA)).toMatchObject({ ordersPaid: 1, revenue: 99900 });
    const before = await as((tx) => agencyReport(tx, agencyId, RANGE.previous));
    expect(before.find((r) => r.subAccountId === clientA)).toMatchObject({ ordersPaid: 0, revenue: 0 });
    expect(before.find((r) => r.subAccountId === internalId)).toMatchObject({ ordersPaid: 1, revenue: 299900 });
    expect(await as((tx) => agencyReport(tx, agencyId, RANGE), stranger)).toEqual([]);
  });
});
