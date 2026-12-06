import { agencyMembers, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { agencySaasRevenue, agencySaasRevenueParallel, createAgency, createCourse, createSubAccount, parseRevenueRange, subAccountRevenue, subAccountRevenueParallel } from "../src";
import { legacyAgencySaasRevenue, legacySubAccountRevenue } from "./revenue-legacy";

/**
 * The Revenue pages (agency SaaS revenue and a client account's Revenue) used to run every query one after another in
 * one transaction. They now run independent groups side by side, each in its own transaction. These tests compare the
 * serial and the parallel versions with the previous code, copied unchanged, for several users, ranges and dates.
 */
let t: TestDb;
const u: Record<"owner" | "staff" | "clientAdmin" | "outsider", string> = {} as never;
let agencyId: string;
let internalId: string;
let clientA: string;
let clientB: string;
let clientC: string;
let ref = 0;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const runner = (userId: string) => <T>(fn: (tx: UserTx) => Promise<T>) => as(userId, fn);

const NOWS = [new Date("2026-12-03T06:30:00Z"), new Date("2027-02-10T20:00:00Z")];
const RANGES = [{ range: "30d" }, { range: "7d" }, { range: "12m" }, { range: "last_fy" }, { from: "2026-10-01", to: "2026-11-15" }, { from: "2026-12-01", to: "2026-12-01" }];

async function product(sub: string, name: string, amount: number, extra: { courseId?: string; billing?: string; bump?: string; plan?: string; role?: string } = {}) {
  const [row] = await t.admin.execute<{ id: string }>(sql`
    insert into products (agency_id, sub_account_id, name, amount, course_id, billing, billing_interval, billing_interval_count, bump_product_id, saas_plan_id, sales_role)
    values (${agencyId}, ${sub}, ${name}, ${amount}, ${extra.courseId ?? null}, ${extra.billing ?? "one_time"},
      ${extra.billing === "subscription" ? "month" : null}, ${extra.billing === "subscription" ? 1 : null}, ${extra.bump ?? null}, ${extra.plan ?? null}, ${extra.role ?? null}) returning id`);
  return row!.id;
}
async function order(sub: string, o: { product: string; name: string; amount: number; paidAt?: string; status?: string; bump?: string; bumpAmount?: number; tax?: number; subscription?: string; seq?: number; currency?: string; refunded?: number }) {
  const [row] = await t.admin.execute<{ id: string }>(sql`
    insert into orders (id, agency_id, sub_account_id, product_id, product_name, amount, currency, provider, provider_ref, status, paid_at, bump_product_id, bump_amount, tax_amount, subscription_id, subscription_seq, refunded_amount, customer)
    values (gen_random_uuid(), ${agencyId}, ${sub}, ${o.product}, ${o.name}, ${o.amount}, ${o.currency ?? "INR"}, 'razorpay', ${`ref_${++ref}`}, ${o.status ?? "paid"},
      ${o.paidAt ?? null}::timestamptz, ${o.bump ?? null}, ${o.bumpAmount ?? 0}, ${o.tax ?? 0}, ${o.subscription ?? null}, ${o.seq ?? null}, ${o.refunded ?? 0},
      ${JSON.stringify({ name: "Ravi Kumar", email: "ravi@buyer.test" })}::jsonb)
    returning id`);
  return row!.id;
}
async function plan(sub: string, p: { product: string; name: string; status: string; amount: number; interval?: string; total?: number; paid?: number; trialEnds?: string; periodEnd?: string; cancelAtEnd?: boolean; ended?: string }) {
  const [row] = await t.admin.execute<{ id: string }>(sql`
    insert into subscriptions (id, agency_id, sub_account_id, product_id, product_name, provider, provider_ref, billing, status, amount, currency, interval, interval_count, total_count, paid_count, trial_ends_at, current_period_end, cancel_at_period_end, ended_at, customer)
    values (gen_random_uuid(), ${agencyId}, ${sub}, ${p.product}, ${p.name}, 'razorpay', ${`sub_${++ref}`}, ${p.total ? "instalments" : "subscription"}, ${p.status}, ${p.amount}, 'INR', ${p.interval ?? "month"}, 1,
      ${p.total ?? null}, ${p.paid ?? 0}, ${p.trialEnds ?? null}::timestamptz, ${p.periodEnd ?? null}::timestamptz, ${p.cancelAtEnd ?? false}, ${p.ended ?? null}::timestamptz,
      ${JSON.stringify({ name: `Buyer ${p.name}` })}::jsonb)
    returning id`);
  return row!.id;
}

beforeAll(async () => {
  t = await createTestDb();
  for (const k of Object.keys({ owner: 1, staff: 1, clientAdmin: 1, outsider: 1 }) as (keyof typeof u)[]) u[k] = await t.createUser(`${k}@example.com`);
  agencyId = await as(u.owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  internalId = await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "ASR workspace" }));
  clientA = await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic A" }));
  clientB = await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic B" }));
  clientC = await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic C" }));
  await t.admin.insert(agencyMembers).values({ agencyId, userId: u.staff, role: "staff" });
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId: clientA, userId: u.clientAdmin, role: "admin" });
  const other = await as(u.outsider, (tx) => createAgency(tx, { name: "Other", slug: "other" }));
  await as(u.outsider, (tx) => createSubAccount(tx, { agencyId: other, name: "Other Co" }));

  // The agency's SaaS side: plans sold from its own workspace.
  await t.admin.execute(sql`update sub_accounts set kind = 'internal' where id = ${internalId}`);
  const [planStarter, planPro] = (
    await t.admin.execute<{ id: string }>(sql`insert into plans (level, agency_id, name, price) values ('sub_account', ${agencyId}, 'Starter', 99900), ('sub_account', ${agencyId}, 'Pro', 299900) returning id`)
  ).map((r) => r.id) as [string, string];
  const saasPro = await product(internalId, "Pro plan", 299900, { billing: "subscription", plan: planPro });
  const saasStarter = await product(internalId, "Starter plan", 99900, { billing: "subscription", plan: planStarter });
  const ebook = await product(internalId, "Agency ebook", 49900);
  const pro1 = await plan(internalId, { product: saasPro, name: "Pro plan", status: "active", amount: 299900, paid: 2, periodEnd: "2026-12-20T00:00:00Z" });
  const pro2 = await plan(internalId, { product: saasPro, name: "Pro plan", status: "cancelled", amount: 299900, paid: 1, ended: "2026-11-28T00:00:00Z" });
  const st1 = await plan(internalId, { product: saasStarter, name: "Starter plan", status: "active", amount: 99900, paid: 4, periodEnd: "2026-12-11T00:00:00Z", cancelAtEnd: true });
  await plan(internalId, { product: saasPro, name: "Pro plan", status: "active", amount: 299900, trialEnds: "2026-12-08T00:00:00Z" });
  await plan(internalId, { product: saasPro, name: "Pro plan", status: "past_due", amount: 299900, paid: 3 });
  await order(internalId, { product: saasPro, name: "Pro plan", amount: 299900, paidAt: "2026-11-20T10:00:00Z", subscription: pro1, seq: 2, tax: 45747 });
  const refunded = await order(internalId, { product: saasPro, name: "Pro plan", amount: 299900, paidAt: "2026-11-05T10:00:00Z", subscription: pro2, seq: 1, refunded: 100000 });
  await t.admin.execute(sql`insert into refunds (id, agency_id, sub_account_id, order_id, amount, currency, source, status, created_at) values
    (gen_random_uuid(), ${agencyId}, ${internalId}, ${refunded}, 100000, 'INR', 'provider', 'succeeded', '2026-11-29T10:00:00Z')`);
  await order(internalId, { product: saasPro, name: "Pro plan", amount: 299900, paidAt: "2026-10-20T10:00:00Z", subscription: pro1, seq: 1 });
  for (let i = 1; i <= 4; i++) await order(internalId, { product: saasStarter, name: "Starter plan", amount: 99900, paidAt: `2026-${String(7 + i).padStart(2, "0")}-11T05:00:00Z`, subscription: st1, seq: i });
  await order(internalId, { product: saasPro, name: "Pro plan", amount: 4000, currency: "USD", paidAt: "2026-11-12T10:00:00Z" });
  await order(internalId, { product: ebook, name: "Agency ebook", amount: 49900, paidAt: "2026-11-12T10:00:00Z" });
  await t.admin.execute(sql`update sub_accounts set plan_id = ${planPro}, billing_subscription_id = ${pro1} where id = ${clientA}`);
  await t.admin.execute(sql`update sub_accounts set plan_id = ${planPro}, billing_subscription_id = ${pro2}, billing_paused_at = '2026-11-28T00:00:00Z', billing_pause_reason = 'cancelled' where id = ${clientB}`);
  await t.admin.execute(sql`update sub_accounts set plan_id = ${planStarter}, billing_subscription_id = ${st1}, billing_paused_at = '2026-12-09T00:00:00Z', billing_pause_reason = 'payment_failed' where id = ${clientC}`);
  await t.admin.execute(sql`update sub_accounts set created_at = '2026-11-15T00:00:00Z' where id in (${clientA}, ${clientB})`);
  await t.admin.execute(sql`update sub_accounts set created_at = '2026-09-01T00:00:00Z' where id = ${clientC}`);
  await t.admin.execute(sql`
    insert into client_onboardings (agency_id, sub_account_id, source, source_ref, plan_id, status, created_at) values
      (${agencyId}, ${clientA}, 'checkout', 'subscription:a', ${planPro}, 'created', '2026-11-20T10:00:00Z'),
      (${agencyId}, ${clientB}, 'checkout', 'subscription:b', ${planPro}, 'created', '2026-10-25T10:00:00Z'),
      (${agencyId}, null, 'checkout', 'order:dup', ${planPro}, 'duplicate', '2026-11-21T10:00:00Z'),
      (${agencyId}, ${clientC}, 'manual', 'manual:c', ${planStarter}, 'created', '2026-11-22T10:00:00Z')`);

  // Client account A's own sales: a course with an order bump, an L1 offer from a funnel, an upsell, subscriptions,
  // instalments, refunds, pending and failed orders, and another currency.
  const courseId = await as(u.owner, (tx) => createCourse(tx, { agencyId, subAccountId: clientA, userId: u.owner }, "Yoga basics"));
  const workbook = await product(clientA, "Workbook", 50000);
  const course = await product(clientA, "Yoga course", 200000, { courseId, bump: workbook });
  const l1 = await product(clientA, "Starter guide", 49900);
  const upsell = await product(clientA, "VIP call", 499900, { role: "upsell" });
  const membership = await product(clientA, "Membership", 99900, { billing: "subscription" });
  await t.admin.execute(sql`insert into funnels (agency_id, sub_account_id, name, type, settings) values (${agencyId}, ${clientA}, 'CAM', 'cam', ${JSON.stringify({ offerProductId: l1 })}::jsonb)`);
  const s1 = await plan(clientA, { product: membership, name: "Membership", status: "active", amount: 99900, paid: 2, periodEnd: "2026-12-15T00:00:00Z" });
  const s3 = await plan(clientA, { product: membership, name: "Membership", status: "cancelled", amount: 49900, paid: 1, ended: "2026-11-30T00:00:00Z" });
  await plan(clientA, { product: membership, name: "Membership", status: "active", amount: 99900, trialEnds: "2026-12-10T00:00:00Z" });
  await plan(clientA, { product: membership, name: "Membership", status: "past_due", amount: 1200000, interval: "year", paid: 1 });
  await plan(clientA, { product: membership, name: "Coaching", status: "active", amount: 100000, total: 3, paid: 1, periodEnd: "2026-12-20T00:00:00Z" });
  await plan(clientA, { product: membership, name: "Membership", status: "active", amount: 29900, paid: 3, periodEnd: "2026-12-12T00:00:00Z", cancelAtEnd: true });
  const orderA = await order(clientA, { product: course, name: "Yoga course", amount: 250000, paidAt: "2026-11-20T10:00:00Z", bump: workbook, bumpAmount: 50000, tax: 38136, refunded: 50000 });
  await order(clientA, { product: course, name: "Yoga course", amount: 200000, paidAt: "2026-06-02T10:00:00Z" });
  await order(clientA, { product: l1, name: "Starter guide", amount: 49900, paidAt: "2026-11-10T10:00:00Z" });
  await order(clientA, { product: l1, name: "Starter guide", amount: 49900, paidAt: "2026-11-03T18:40:00Z" });
  await order(clientA, { product: l1, name: "Starter guide", amount: 49900, paidAt: "2026-11-03T18:20:00Z" });
  await order(clientA, { product: l1, name: "Starter guide", amount: 49900, paidAt: "2025-05-03T08:20:00Z" });
  await order(clientA, { product: upsell, name: "VIP call", amount: 499900, paidAt: "2026-12-01T08:00:00Z" });
  await order(clientA, { product: membership, name: "Membership", amount: 99900, paidAt: "2026-11-15T10:00:00Z", subscription: s1, seq: 2 });
  await order(clientA, { product: membership, name: "Membership", amount: 99900, paidAt: "2026-10-15T10:00:00Z", subscription: s1, seq: 1 });
  await order(clientA, { product: membership, name: "Membership", amount: 49900, paidAt: "2026-11-06T10:00:00Z", subscription: s3, seq: 1 });
  await order(clientA, { product: l1, name: "Starter guide", amount: 49900, status: "pending" });
  await order(clientA, { product: l1, name: "Starter guide", amount: 49900, status: "failed" });
  await order(clientA, { product: l1, name: "Starter guide", amount: 2000, currency: "USD", paidAt: "2026-11-12T10:00:00Z" });
  await t.admin.execute(sql`insert into refunds (id, agency_id, sub_account_id, order_id, amount, currency, source, status, created_at) values
    (gen_random_uuid(), ${agencyId}, ${clientA}, ${orderA}, 50000, 'INR', 'provider', 'succeeded', '2026-11-25T10:00:00Z'),
    (gen_random_uuid(), ${agencyId}, ${clientA}, ${orderA}, 10000, 'INR', 'provider', 'failed', '2026-11-26T10:00:00Z')`);
  // Client B only sells in dollars: the report's currency follows.
  const usdOnly = await product(clientB, "Course (USD)", 5000);
  await order(clientB, { product: usdOnly, name: "Course (USD)", amount: 5000, currency: "USD", paidAt: "2026-11-18T10:00:00Z" });
  await order(clientB, { product: usdOnly, name: "Course (USD)", amount: 5000, currency: "USD", paidAt: "2026-11-19T10:00:00Z", refunded: 5000 });
});

afterAll(async () => {
  await t?.cleanup();
});

const cases = () => NOWS.flatMap((now) => RANGES.map((q) => ({ now, range: parseRevenueRange(q, now), label: `${now.toISOString()} ${JSON.stringify(q)}` })));

describe("agency SaaS revenue: same answer as before, serial and side by side", () => {
  it("for every user, range and date", async () => {
    let compared = 0;
    for (const who of Object.keys(u) as (keyof typeof u)[]) {
      for (const c of cases()) {
        const before = await as(u[who], (tx) => legacyAgencySaasRevenue(tx, agencyId, c.range, c.now));
        expect(await as(u[who], (tx) => agencySaasRevenue(tx, agencyId, c.range, c.now)), `${who} ${c.label}`).toEqual(before);
        expect(await agencySaasRevenueParallel(runner(u[who]), agencyId, c.range, c.now), `${who} ${c.label}`).toEqual(before);
        compared++;
      }
    }
    expect(compared).toBe(4 * NOWS.length * RANGES.length);
  });

  it("isn't comparing empty reports", async () => {
    const [now] = NOWS;
    const r = await agencySaasRevenueParallel(runner(u.owner), agencyId, parseRevenueRange({ range: "30d" }, now), now);
    expect(r.totals).toMatchObject({ orders: 3, gross: 699700, refunds: 100000, subscriptionsSold: 1, renewals: 2 });
    expect(r.products.map((p) => p.name)).toEqual(["Pro plan", "Starter plan"]);
    expect(r.clients).toMatchObject({ total: 3, new: 2, sold: 1, paused: 1, inGrace: 1, onSubscription: 3 });
    expect(r.plans).toMatchObject({ activeSubscriptions: 2, activeTrials: 1 });
    expect(r.monthly.some((m) => m.gross > 0)).toBe(true);
    const staff = await agencySaasRevenueParallel(runner(u.staff), agencyId, parseRevenueRange({ range: "30d" }, now), now);
    expect(staff.totals.orders).toBeGreaterThan(0);
    const outsider = await agencySaasRevenueParallel(runner(u.outsider), agencyId, parseRevenueRange({ range: "30d" }, now), now);
    expect(outsider.totals).toMatchObject({ orders: 0, gross: 0 });
    expect(outsider.clients).toMatchObject({ total: 0 });
    expect(outsider.paused).toEqual([]);
  });
});

describe("client account revenue: same answer as before, serial and side by side", () => {
  it("for every user, account, range and date", async () => {
    let compared = 0;
    for (const who of Object.keys(u) as (keyof typeof u)[]) {
      for (const sub of [clientA, clientB, internalId]) {
        for (const c of cases()) {
          const before = await as(u[who], (tx) => legacySubAccountRevenue(tx, sub, c.range, c.now));
          expect(await as(u[who], (tx) => subAccountRevenue(tx, sub, c.range, c.now)), `${who} ${sub} ${c.label}`).toEqual(before);
          expect(await subAccountRevenueParallel(runner(u[who]), sub, c.range, c.now), `${who} ${sub} ${c.label}`).toEqual(before);
          compared++;
        }
      }
    }
    expect(compared).toBe(4 * 3 * NOWS.length * RANGES.length);
  });

  it("isn't comparing empty reports", async () => {
    const [now] = NOWS;
    const range = parseRevenueRange({ range: "30d" }, now);
    const r = await subAccountRevenueParallel(runner(u.clientAdmin), clientA, range, now);
    expect(r.currency).toBe("INR");
    expect(r.totals).toMatchObject({ orders: 6, coursesSold: 1 });
    expect(r.totals.refunds).toBe(50000);
    const roles = Object.fromEntries(r.products.map((p) => [p.name, p.role]));
    expect(roles).toMatchObject({ "Yoga course": "course", Workbook: "bump", "Starter guide": "l1", "VIP call": "upsell", Membership: "subscription" });
    expect(r.plans).toMatchObject({ activeTrials: 1, instalmentPlans: 1 });
    const usd = await subAccountRevenueParallel(runner(u.owner), clientB, range, now);
    expect(usd.currency).toBe("USD");
    expect(usd.totals).toMatchObject({ orders: 2, gross: 10000 });
    // The client admin of A can't see B; the outsider sees nothing.
    expect((await subAccountRevenueParallel(runner(u.clientAdmin), clientB, range, now)).totals).toMatchObject({ orders: 0, gross: 0 });
    expect((await subAccountRevenueParallel(runner(u.outsider), clientA, range, now)).totals).toMatchObject({ orders: 0, gross: 0 });
  });
});
