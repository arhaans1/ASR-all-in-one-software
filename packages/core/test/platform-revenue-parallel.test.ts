import { withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, parseRevenueRange, platformRevenue, platformRevenueParallel } from "../src";
import { legacyPlatformRevenue } from "./platform-revenue-legacy";

/**
 * The platform revenue page used to run every query one after another in one transaction. It now runs three
 * independent groups side by side, each in its own transaction. These tests compare the serial and the parallel
 * versions with the previous code, copied unchanged, for the platform owner and everyone it refuses.
 */
let t: TestDb;
const u: Record<"owner" | "support" | "agencyOwner" | "outsider", string> = {} as never;
const ag: Record<string, string> = {};
let seq = 0;
const as = <T>(sub: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub }, fn);
const runner = (sub: string) => <T>(fn: (tx: UserTx) => Promise<T>) => as(sub, fn);

const NOWS = [new Date("2026-12-03T06:30:00Z"), new Date("2027-04-02T20:00:00Z")];
const RANGES = [{ range: "30d" }, { range: "7d" }, { range: "90d" }, { range: "12m" }, { range: "this_fy" }, { range: "last_fy" }, { from: "2026-10-01", to: "2026-11-15" }, { from: "2026-11-10", to: "2026-11-10" }];
const ENVS: Record<string, string | undefined>[] = [{}, { PLATFORM_PLAN_PRICES: JSON.stringify({ starter: "₹2,999 / month", pro: "₹99,990 / year" }) }];

async function invoice(agency: string, plan: string, issuedAt: string, split: { taxable: number; cgst?: number; sgst?: number; igst?: number }) {
  const total = split.taxable + (split.cgst ?? 0) + (split.sgst ?? 0) + (split.igst ?? 0);
  seq++;
  await t.admin.execute(sql`
    insert into agency_invoices (agency_id, number, fy, seq, provider, provider_payment_id, plan, issued_at, seller, buyer, place_of_supply, lines, currency, taxable, cgst, sgst, igst, total)
    values (${agency}, ${`ASR/2026-27/${String(seq).padStart(4, "0")}`}, '2026-27', ${seq}, 'razorpay', ${`pay_p_${seq}`}, ${plan}, ${issuedAt}::timestamptz,
      '{"legalName":"ASR","gstin":"29ABCDE1234F1Z5","address":"Bengaluru","stateCode":"29","businessName":"ASR"}'::jsonb,
      ${JSON.stringify({ name: "Agency", gstin: "27ABCDE1234F1Z5" })}::jsonb, '29', '[]'::jsonb, 'INR', ${split.taxable}, ${split.cgst ?? 0}, ${split.sgst ?? 0}, ${split.igst ?? 0}, ${total})`);
}
async function plan(agency: string, p: { plan: string; status: string; periodEnd?: string; trialEnds?: string; pending?: string }) {
  await t.admin.execute(sql`
    insert into agency_subscriptions (agency_id, provider, plan, provider_subscription_id, status, current_period_end, trial_ends_at, pending_plan)
    values (${agency}, 'razorpay', ${p.plan}, ${`sub_p_${agency}`}, ${p.status}, ${p.periodEnd ?? null}::timestamptz, ${p.trialEnds ?? null}::timestamptz, ${p.pending ?? null})`);
}

beforeAll(async () => {
  t = await createTestDb();
  for (const k of Object.keys({ owner: 1, support: 1, agencyOwner: 1, outsider: 1 }) as (keyof typeof u)[]) u[k] = await t.createUser(`${k}@example.com`);
  await t.admin.execute(sql`insert into platform_admins (user_id, role) values (${u.owner}, 'owner'), (${u.support}, 'support')`);
  for (const k of ["a", "b", "c", "d", "e", "f", "g"]) ag[k] = await as(u.agencyOwner, (tx) => createAgency(tx, { name: `Agency ${k.toUpperCase()}`, slug: `agency-${k}` }));
  await t.admin.execute(sql`update agencies set created_at = '2026-06-01T00:00:00Z' where id in (${ag.a}, ${ag.c}, ${ag.d})`);
  await t.admin.execute(sql`update agencies set created_at = '2026-11-20T00:00:00Z' where id in (${ag.b}, ${ag.e})`);
  await t.admin.execute(sql`update agencies set created_at = '2026-10-20T00:00:00Z' where id = ${ag.f}`);
  await t.admin.execute(sql`update agencies set created_at = '2027-03-30T00:00:00Z', plan = 'pro' where id = ${ag.g}`);
  await t.admin.execute(sql`update agencies set plan = 'starter' where id in (${ag.b}, ${ag.d})`);

  await plan(ag.a!, { plan: "pro", status: "active", periodEnd: "2026-12-10T00:00:00Z", pending: "starter" });
  await plan(ag.b!, { plan: "starter", status: "active", trialEnds: "2026-12-12T00:00:00Z" });
  await plan(ag.c!, { plan: "pro", status: "past_due" });
  await plan(ag.d!, { plan: "starter", status: "cancelled" });
  await plan(ag.e!, { plan: "pro", status: "pending" });
  await plan(ag.g!, { plan: "pro", status: "active", periodEnd: "2027-04-30T00:00:00Z" });
  // No invoice of its own: priced from the latest Starter invoice (B's, not D's older one).
  await plan(ag.f!, { plan: "starter", status: "active", periodEnd: "2026-12-18T00:00:00Z" });

  await invoice(ag.a!, "pro", "2026-10-10T10:00:00Z", { taxable: 999900, cgst: 90000, sgst: 90000 });
  await invoice(ag.a!, "pro", "2026-11-10T10:00:00Z", { taxable: 999900, cgst: 90000, sgst: 90000 });
  await invoice(ag.c!, "pro", "2026-11-15T10:00:00Z", { taxable: 999900, igst: 180000 });
  await invoice(ag.d!, "starter", "2026-09-01T10:00:00Z", { taxable: 299900, cgst: 26991, sgst: 26991 });
  // 00:10 on 1 December in India, still 30 November in UTC.
  await invoice(ag.b!, "starter", "2026-11-30T18:40:00Z", { taxable: 249900, cgst: 22491, sgst: 22491 });
  await invoice(ag.g!, "pro", "2027-03-31T12:00:00Z", { taxable: 999900, igst: 180000 });
  await invoice(ag.a!, "pro", "2025-05-10T10:00:00Z", { taxable: 899900, cgst: 81000, sgst: 81000 });
});

afterAll(async () => {
  await t?.cleanup();
});

describe("platform revenue: same answer as before, serial and side by side", () => {
  it("for the platform owner, every range, date and price setting", async () => {
    let compared = 0;
    for (const now of NOWS)
      for (const q of RANGES)
        for (const env of ENVS) {
          const range = parseRevenueRange(q, now);
          const label = `${now.toISOString()} ${JSON.stringify(q)} ${JSON.stringify(env)}`;
          const before = await as(u.owner, (tx) => legacyPlatformRevenue(tx, range, now, env));
          expect(await as(u.owner, (tx) => platformRevenue(tx, range, now, env)), label).toEqual(before);
          expect(await platformRevenueParallel(runner(u.owner), range, now, env), label).toEqual(before);
          compared++;
        }
    expect(compared).toBe(NOWS.length * RANGES.length * ENVS.length);
  });

  it("isn't comparing empty reports", async () => {
    const [now] = NOWS;
    const r = await platformRevenueParallel(runner(u.owner), parseRevenueRange({ range: "30d" }, now), now, {});
    expect(r.totals).toMatchObject({ invoices: 3, firstPayments: 2, payingAgencies: 3 });
    expect(r.previous.invoices).toBe(1);
    expect(r.agencies).toMatchObject({ total: 7, new: 2, previousNew: 1 });
    expect(r.subscriptions).toMatchObject({ active: 3, trial: 1, failing: 1, cancelled: 1, pending: 1, pendingDowngrades: 1 });
    expect(r.plans.mrr).toBeGreaterThan(0);
    expect(r.monthly.some((m) => m.invoices > 0)).toBe(true);
  });

  it("refuses everyone else the same way", async () => {
    const range = parseRevenueRange({ range: "30d" }, NOWS[0]);
    for (const who of ["support", "agencyOwner", "outsider"] as const) {
      const before = await as(u[who], (tx) => legacyPlatformRevenue(tx, range, NOWS[0], {})).then(() => "ok", (e: Error) => e.message);
      expect(before, who).not.toBe("ok");
      expect(await as(u[who], (tx) => platformRevenue(tx, range, NOWS[0], {})).then(() => "ok", (e: Error) => e.message), who).toBe(before);
      expect(await platformRevenueParallel(runner(u[who]), range, NOWS[0], {}).then(() => "ok", (e: Error) => e.message), who).toBe(before);
    }
  });
});
