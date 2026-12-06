import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { planPriceLabels, type PaidPlan } from "./agency-billing";
import { change, IST, istStart, rangeMonths, type RevenueRange } from "./revenue-range";
import type { ReportRunner } from "./reports";
import { oneAfterAnother, planSummary, sideBySide, type Parts, type PlanRow } from "./revenue";

/**
 * The platform owner's view of ASR's own income from agencies: agencies sold, billing revenue from
 * ASR's GST invoices (one per plan charge, GST included), MRR from each agency's paid plan, trials,
 * failing and cancelled plans, renewals, expected revenue and GST collected. Only the platform owner
 * can read agency plans (app.platform_agency_subscriptions refuses everyone else); invoices are
 * readable by the platform owner under RLS.
 */

const n = (v: unknown) => Number(v ?? 0);
const ts = (d: Date) => d.toISOString();

/**
 * A plan's price from its display label (PLATFORM_PLAN_PRICES, e.g. "₹2,999 / month"): paise and
 * billing period. Null when there's no number in it.
 */
export function parsePlanPrice(label: string | undefined): { amount: number; interval: "month" | "year" } | null {
  if (!label) return null;
  const m = label.replace(/,/g, "").match(/(\d+(?:\.\d{1,2})?)/);
  if (!m) return null;
  return { amount: Math.round(Number(m[1]) * 100), interval: /year|yr|annual/i.test(label) ? "year" : "month" };
}

type SubRow = {
  agency_id: string;
  agency_name: string;
  agency_plan: string;
  plan: string;
  provider: string;
  status: string;
  current_period_end: string | null;
  first_active_at: string | null;
  trial_ends_at: string | null;
  pending_plan: string | null;
  created_at: string;
  updated_at: string;
};

export async function platformRevenue(tx: UserTx, range: RevenueRange, now = new Date(), env: Record<string, string | undefined> = process.env) {
  return platformRevenueIn(oneAfterAnother(tx), range, now, env);
}

/** The same report, its three independent groups of queries side by side (each as the signed-in person, with RLS). */
export async function platformRevenueParallel(run: ReportRunner, range: RevenueRange, now = new Date(), env: Record<string, string | undefined> = process.env) {
  return platformRevenueIn(sideBySide(run), range, now, env);
}

async function platformRevenueIn(parts: Parts, range: RevenueRange, now: Date, env: Record<string, string | undefined>) {
  const months = rangeMonths(range);
  const monthsFrom = istStart(`${months[0]}-01`);

  const totals = async (tx: UserTx, from: Date, to: Date) => {
    const [t] = await tx.execute<Record<string, unknown>>(sql`
      with first as (select agency_id, min(issued_at) as at from agency_invoices group by agency_id)
      select count(*) as invoices, coalesce(sum(i.total), 0) as gross, coalesce(sum(i.taxable), 0) as taxable,
        coalesce(sum(i.cgst), 0) as cgst, coalesce(sum(i.sgst), 0) as sgst, coalesce(sum(i.igst), 0) as igst,
        count(*) filter (where i.issued_at = f.at) as first_payments, coalesce(sum(i.total) filter (where i.issued_at = f.at), 0) as first_amount,
        count(distinct i.agency_id) as paying_agencies
      from agency_invoices i join first f on f.agency_id = i.agency_id
      where i.issued_at >= ${ts(from)}::timestamptz and i.issued_at < ${ts(to)}::timestamptz`);
    const gst = n(t!.cgst) + n(t!.sgst) + n(t!.igst);
    return {
      invoices: n(t!.invoices),
      gross: n(t!.gross),
      taxable: n(t!.taxable),
      cgst: n(t!.cgst),
      sgst: n(t!.sgst),
      igst: n(t!.igst),
      gst,
      firstPayments: n(t!.first_payments),
      firstAmount: n(t!.first_amount),
      renewalAmount: n(t!.gross) - n(t!.first_amount),
      payingAgencies: n(t!.paying_agencies),
    };
  };
  // Agency plans and what each one charges: the agency's latest invoice, else the latest invoice for that plan, else the price label.
  const planData = async (tx: UserTx) =>
    [
      await tx.execute<SubRow>(sql`select * from app.platform_agency_subscriptions()`),
      await tx.execute<{ agency_id: string; plan: string; total: unknown }>(sql`
        select distinct on (agency_id) agency_id, plan, total from agency_invoices order by agency_id, issued_at desc`),
      await tx.execute<{ plan: string; total: unknown }>(sql`
        select distinct on (plan) plan, total from agency_invoices order by plan, issued_at desc`),
    ] as const;
  // The monthly chart, and agencies: how many, new in the range, and on which plan.
  const monthsAndAgencies = async (tx: UserTx) =>
    [
      await tx.execute<Record<string, unknown>>(sql`
        select to_char(issued_at at time zone ${IST}, 'YYYY-MM') as m, count(*) as invoices, sum(total) as gross, sum(taxable) as taxable, sum(cgst + sgst + igst) as gst
        from agency_invoices where issued_at >= ${ts(monthsFrom)}::timestamptz and issued_at < ${ts(range.to)}::timestamptz group by 1`),
      await tx.execute<Record<string, unknown>>(sql`
        select count(*) as agencies,
          count(*) filter (where created_at >= ${ts(range.from)}::timestamptz and created_at < ${ts(range.to)}::timestamptz) as new_agencies,
          count(*) filter (where created_at >= ${ts(range.previous.from)}::timestamptz and created_at < ${ts(range.previous.to)}::timestamptz) as prev_new_agencies
        from agencies`),
      await tx.execute<{ plan: string; agencies: unknown }>(sql`select plan, count(*) as agencies from agencies group by plan order by 2 desc, 1`),
    ] as const;
  const [[subs, latest, latestByPlan], [cur, prev], [monthRows, [a], byPlanRows]] = await parts([
    planData,
    async (tx: UserTx) => [await totals(tx, range.from, range.to), await totals(tx, range.previous.from, range.previous.to)] as const,
    monthsAndAgencies,
  ] as const);

  const byMonth = new Map(monthRows.map((r) => [String(r.m), r]));
  const monthly = months.map((m) => {
    const r = byMonth.get(m);
    return { month: m, invoices: n(r?.invoices), gross: n(r?.gross), taxable: n(r?.taxable), gst: n(r?.gst) };
  });

  const labels = planPriceLabels(env);
  const byAgency = new Map(latest.map((r) => [r.agency_id, { plan: r.plan, total: n(r.total) }]));
  const planInvoice = new Map(latestByPlan.map((r) => [r.plan, n(r.total)]));
  const unpriced = new Set<string>();
  const price = (agencyId: string, plan: string) => {
    const own = byAgency.get(agencyId);
    const label = parsePlanPrice(labels[plan as PaidPlan]);
    if (own && own.plan === plan) return { amount: own.total, interval: label?.interval ?? "month" };
    if (planInvoice.has(plan)) return { amount: planInvoice.get(plan)!, interval: label?.interval ?? "month" };
    if (label) return label;
    unpriced.add(plan);
    return { amount: 0, interval: "month" as const };
  };

  const plans: PlanRow[] = subs
    .filter((s) => s.status !== "pending")
    .map((s) => {
      const p = price(s.agency_id, s.plan);
      const trialEndsAt = s.trial_ends_at ? new Date(s.trial_ends_at) : null;
      const trial = s.status === "active" && !!trialEndsAt && trialEndsAt > now;
      return {
        id: s.agency_id,
        status: s.status,
        amount: p.amount,
        interval: p.interval,
        intervalCount: 1,
        totalCount: null,
        paidCount: trial ? 0 : 1,
        trialEndsAt,
        currentPeriodEnd: s.current_period_end ? new Date(s.current_period_end) : null,
        cancelAtPeriodEnd: false,
        endedAt: s.status === "cancelled" ? new Date(s.updated_at) : null,
        productName: s.plan === "pro" ? "Pro" : s.plan === "starter" ? "Starter" : s.plan,
        contactId: null,
        buyer: s.agency_name,
        email: null,
      };
    });
  const summary = planSummary(plans, range, now);
  const status = (st: string) => subs.filter((s) => s.status === st).length;
  const newAgencies = n(a?.new_agencies);
  return {
    range: { fromDay: range.fromDay, toDay: range.toDay, label: range.label, previous: range.previous },
    totals: cur,
    previous: prev,
    changes: { gross: change(cur.gross, prev.gross), gst: change(cur.gst, prev.gst), newAgencies: change(newAgencies, n(a?.prev_new_agencies)) },
    monthly,
    agencies: {
      total: n(a?.agencies),
      new: newAgencies,
      previousNew: n(a?.prev_new_agencies),
      byPlan: byPlanRows.map((r) => ({ plan: r.plan, agencies: n(r.agencies) })),
    },
    subscriptions: {
      active: summary.activeSubscriptions,
      trial: summary.activeTrials,
      failing: status("past_due"),
      cancelled: status("cancelled"),
      pending: status("pending"),
      pendingDowngrades: subs.filter((s) => s.status === "active" && s.pending_plan).length,
      byPlan: (["starter", "pro"] as const).map((plan) => ({ plan, active: plans.filter((p) => p.status === "active" && subs.find((s) => s.agency_id === p.id)?.plan === plan).length })),
    },
    plans: summary,
    unpriced: [...unpriced],
  };
}
export type PlatformRevenue = Awaited<ReturnType<typeof platformRevenue>>;

/** ASR's invoices to agencies in the range, for the CSV (India time; amounts in rupees). */
export async function platformInvoicesCsvRows(tx: UserTx, range: RevenueRange) {
  const rows = await tx.execute<Record<string, unknown>>(sql`
    select i.number, to_char(i.issued_at at time zone ${IST}, 'YYYY-MM-DD HH24:MI') as issued, a.name as agency, i.plan, i.place_of_supply, i.buyer ->> 'gstin' as gstin,
      i.taxable, i.cgst, i.sgst, i.igst, i.total, i.currency
    from agency_invoices i left join agencies a on a.id = i.agency_id
    where i.issued_at >= ${ts(range.from)}::timestamptz and i.issued_at < ${ts(range.to)}::timestamptz order by i.issued_at limit 20000`);
  const money = (v: unknown) => (n(v) / 100).toFixed(2);
  return [
    ["Invoice", "Issued (IST)", "Agency", "Plan", "Place of supply", "Agency GSTIN", "Taxable value", "CGST", "SGST", "IGST", "Total", "Currency"],
    ...rows.map((r) => [String(r.number), String(r.issued), String(r.agency ?? ""), String(r.plan), String(r.place_of_supply), String(r.gstin ?? ""), money(r.taxable), money(r.cgst), money(r.sgst), money(r.igst), money(r.total), String(r.currency)]),
  ];
}
