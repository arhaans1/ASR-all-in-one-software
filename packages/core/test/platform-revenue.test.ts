import { withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, parsePlanPrice, parseRevenueRange, platformInvoicesCsvRows, platformRevenue } from "../src";

// 12:00 in India on 3 December 2026; "last 30 days" is 4 November to 3 December.
const NOW = new Date("2026-12-03T06:30:00Z");
const RANGE = parseRevenueRange({ range: "30d" }, NOW);

describe("plan price labels", () => {
  it("reads rupees and the billing period from PLATFORM_PLAN_PRICES labels", () => {
    expect(parsePlanPrice("₹2,999 / month")).toEqual({ amount: 299900, interval: "month" });
    expect(parsePlanPrice("₹29,990 / year")).toEqual({ amount: 2999000, interval: "year" });
    expect(parsePlanPrice("Rs 999.50 per month")).toEqual({ amount: 99950, interval: "month" });
    expect(parsePlanPrice("Contact us")).toBeNull();
    expect(parsePlanPrice(undefined)).toBeNull();
  });
});

describe("platform revenue (platform owner only)", () => {
  let t: TestDb;
  let owner: string;
  let staff: string;
  let agencyOwner: string;
  const ag: Record<string, string> = {};
  let seq = 0;
  const as = <T>(sub: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub }, fn);

  async function invoice(agency: string, plan: string, issuedAt: string, split: { taxable: number; cgst?: number; sgst?: number; igst?: number }) {
    const total = split.taxable + (split.cgst ?? 0) + (split.sgst ?? 0) + (split.igst ?? 0);
    seq++;
    await t.admin.execute(sql`
      insert into agency_invoices (agency_id, number, fy, seq, provider, provider_payment_id, plan, issued_at, seller, buyer, place_of_supply, lines, currency, taxable, cgst, sgst, igst, total)
      values (${agency}, ${`ASR/2026-27/${String(seq).padStart(4, "0")}`}, '2026-27', ${seq}, 'razorpay', ${`pay_r3_${seq}`}, ${plan}, ${issuedAt}::timestamptz,
        '{"legalName":"ASR","gstin":"29ABCDE1234F1Z5","address":"Bengaluru","stateCode":"29","businessName":"ASR"}'::jsonb,
        ${JSON.stringify({ name: "Agency", gstin: "27ABCDE1234F1Z5" })}::jsonb, '29', '[]'::jsonb, 'INR', ${split.taxable}, ${split.cgst ?? 0}, ${split.sgst ?? 0}, ${split.igst ?? 0}, ${total})`);
  }
  async function plan(agency: string, p: { plan: string; status: string; periodEnd?: string; trialEnds?: string; updatedAt?: string; pending?: string }) {
    await t.admin.execute(sql`
      insert into agency_subscriptions (agency_id, provider, plan, provider_subscription_id, status, current_period_end, trial_ends_at, pending_plan)
      values (${agency}, 'razorpay', ${p.plan}, ${`sub_r3_${agency}`}, ${p.status}, ${p.periodEnd ?? null}::timestamptz, ${p.trialEnds ?? null}::timestamptz, ${p.pending ?? null})`);
    if (p.updatedAt) {
      // The set_updated_at trigger would stamp the real time, so back-date with it off (the test's clock is fixed).
      await t.admin.execute(sql`alter table agency_subscriptions disable trigger set_updated_at`);
      await t.admin.execute(sql`update agency_subscriptions set updated_at = ${p.updatedAt}::timestamptz where agency_id = ${agency}`);
      await t.admin.execute(sql`alter table agency_subscriptions enable trigger set_updated_at`);
    }
  }

  beforeAll(async () => {
    t = await createTestDb();
    owner = await t.createUser("owner@asr.test");
    staff = await t.createUser("staff@asr.test");
    agencyOwner = await t.createUser("agency@example.com");
    await t.admin.execute(sql`insert into platform_admins (user_id, role) values (${owner}, 'owner'), (${staff}, 'support')`);
    for (const k of ["a", "b", "c", "d", "e", "f"]) ag[k] = await as(agencyOwner, (tx) => createAgency(tx, { name: `Agency ${k.toUpperCase()}`, slug: `agency-${k}` }));
    await t.admin.execute(sql`update agencies set created_at = '2026-06-01T00:00:00Z' where id in (${ag.a}, ${ag.c}, ${ag.d})`);
    await t.admin.execute(sql`update agencies set created_at = '2026-11-20T00:00:00Z' where id in (${ag.b}, ${ag.e}, ${ag.f})`);
    await t.admin.execute(sql`update agencies set created_at = '2026-10-20T00:00:00Z' where id = ${ag.f}`);

    await plan(ag.a!, { plan: "pro", status: "active", periodEnd: "2026-12-10T00:00:00Z", pending: "starter" });
    await plan(ag.b!, { plan: "starter", status: "active", trialEnds: "2026-12-12T00:00:00Z" });
    await plan(ag.c!, { plan: "pro", status: "past_due" });
    await plan(ag.d!, { plan: "starter", status: "cancelled", updatedAt: "2026-11-25T00:00:00Z" });
    await plan(ag.e!, { plan: "pro", status: "pending" });

    // Agency A: first paid in October (previous period), renewed in November; same state (CGST + SGST).
    await invoice(ag.a!, "pro", "2026-10-10T10:00:00Z", { taxable: 999900, cgst: 90000, sgst: 90000 });
    await invoice(ag.a!, "pro", "2026-11-10T10:00:00Z", { taxable: 999900, cgst: 90000, sgst: 90000 });
    // Agency C: first payment in November, another state (IGST).
    await invoice(ag.c!, "pro", "2026-11-15T10:00:00Z", { taxable: 999900, igst: 180000 });
    // Agency D: long ago, on Starter.
    await invoice(ag.d!, "starter", "2026-09-01T10:00:00Z", { taxable: 299900, cgst: 26991, sgst: 26991 });
  });

  afterAll(async () => {
    await t?.cleanup();
  });

  it("billing revenue, GST collected, first payments vs renewals, month on month", async () => {
    const r = await as(owner, (tx) => platformRevenue(tx, RANGE, NOW, {}));
    expect(r.totals).toMatchObject({ invoices: 2, gross: 2359800, taxable: 1999800, cgst: 90000, sgst: 90000, igst: 180000, gst: 360000, firstPayments: 1, firstAmount: 1179900, renewalAmount: 1179900, payingAgencies: 2 });
    expect(r.previous).toMatchObject({ invoices: 1, gross: 1179900 });
    expect(r.changes.gross).toBe(100);
    expect(r.monthly.find((m) => m.month === "2026-11")).toMatchObject({ invoices: 2, gross: 2359800, gst: 360000 });
    expect(r.monthly.find((m) => m.month === "2026-09")).toMatchObject({ invoices: 1, gross: 353882 });
  });

  it("agencies sold, plans, MRR from invoices, trials, failing, churn and expected revenue", async () => {
    const r = await as(owner, (tx) => platformRevenue(tx, RANGE, NOW, {}));
    expect(r.agencies).toMatchObject({ total: 6, new: 2, previousNew: 1 });
    expect(r.subscriptions).toMatchObject({ active: 1, trial: 1, failing: 1, cancelled: 1, pending: 1, pendingDowngrades: 1 });
    // A pays ₹11,799 a month (its latest invoice); B's trial is priced from the latest Starter invoice.
    expect(r.plans).toMatchObject({ mrr: 1179900, arr: 1179900 * 12, trialMrr: 353882 });
    expect(r.plans.stopped).toMatchObject({ cancelled: 1, failing: 1, lostMrr: 353882, atRiskMrr: 1179900, churnRate: 50 });
    expect(r.plans.expected.d30).toBe(1179900 + 353882);
    expect(r.plans.renewals.map((x) => [x.buyer, x.kind])).toEqual([
      ["Agency A", "renewal"],
      ["Agency B", "trial ends"],
    ]);
    expect(r.unpriced).toEqual([]);
  });

  it("falls back to the price labels, and says when a plan has no price", async () => {
    await t.admin.execute(sql`update agency_subscriptions set plan = 'pro' where agency_id = ${ag.b}`);
    await t.admin.execute(sql`update agency_subscriptions set plan = 'starter', status = 'active', current_period_end = '2026-12-20T00:00:00Z' where agency_id = ${ag.c}`);
    await t.admin.execute(sql`update agency_invoices set plan = 'pro' where agency_id = ${ag.d}`);
    const none = await as(owner, (tx) => platformRevenue(tx, RANGE, NOW, {}));
    expect(none.unpriced).toEqual(["starter"]);
    const labelled = await as(owner, (tx) => platformRevenue(tx, RANGE, NOW, { PLATFORM_PLAN_PRICES: JSON.stringify({ starter: "₹2,999 / month" }) }));
    expect(labelled.unpriced).toEqual([]);
    expect(labelled.plans.mrr).toBe(1179900 + 299900);
    // Put things back.
    await t.admin.execute(sql`update agency_subscriptions set plan = 'starter' where agency_id = ${ag.b}`);
    await t.admin.execute(sql`update agency_subscriptions set plan = 'pro', status = 'past_due', current_period_end = null where agency_id = ${ag.c}`);
    await t.admin.execute(sql`update agency_invoices set plan = 'starter' where agency_id = ${ag.d}`);
  });

  it("the invoices CSV (India time)", async () => {
    const rows = await as(owner, (tx) => platformInvoicesCsvRows(tx, RANGE));
    expect(rows).toHaveLength(3);
    expect(rows[1]).toEqual(["ASR/2026-27/0002", "2026-11-10 15:30", "Agency A", "pro", "29", "27ABCDE1234F1Z5", "9999.00", "900.00", "900.00", "0.00", "11799.00", "INR"]);
  });

  it("platform staff and agency owners can't read it", async () => {
    await expect(as(staff, (tx) => platformRevenue(tx, RANGE, NOW, {}))).rejects.toThrow();
    await expect(as(agencyOwner, (tx) => platformRevenue(tx, RANGE, NOW, {}))).rejects.toThrow();
    // Invoices: an agency owner sees only their own agencies' invoices, never others'.
    const own = await as(agencyOwner, (tx) => platformInvoicesCsvRows(tx, RANGE));
    expect(own.slice(1).every((r) => r[2]?.startsWith("Agency"))).toBe(true);
    const outsider = await t.createUser("outsider@example.com");
    expect(await as(outsider, (tx) => platformInvoicesCsvRows(tx, RANGE))).toHaveLength(1);
  });
});
