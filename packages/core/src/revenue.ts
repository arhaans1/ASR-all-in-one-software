import type { UserTx } from "@asr/db";
import { sql, type SQL } from "drizzle-orm";
import { change, expectedCharges, expectedRevenue, IST, istDay, istStart, monthlyValue, rangeMonths, type PlanForecast, type RevenueRange } from "./revenue-range";
import type { ReportRunner } from "./reports";

/**
 * Revenue reports for a client account, read under the viewer's own permissions (RLS on orders,
 * refunds, subscriptions and products: without the payments module everything is empty). Amounts
 * are in the smallest unit (paise) of the account's main currency.
 */

export const SALES_ROLES = { l1: "L1 offer", course: "Course", upsell: "Upsell", bump: "Order bump", subscription: "Subscription or plan", other: "Other" } as const;
export type SalesRole = keyof typeof SALES_ROLES;

/** What part of the sales path a product is: set on the product, else worked out from how it's used. */
export function productRole(p: { id: string; salesRole: string | null; courseId: string | null; billing: string }, used: { l1: Set<string>; bumps: Set<string> }): SalesRole {
  if (p.salesRole && p.salesRole in SALES_ROLES) return p.salesRole as SalesRole;
  if (used.bumps.has(p.id)) return "bump";
  if (used.l1.has(p.id)) return "l1";
  if (p.billing === "subscription" || p.billing === "instalments") return "subscription";
  if (p.courseId) return "course";
  return "other";
}

export type PlanRow = {
  id: string;
  status: string;
  amount: number;
  interval: string;
  intervalCount: number;
  totalCount: number | null;
  paidCount: number;
  trialEndsAt: Date | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  /** Paused (docs/PAYMENTS.md "Pausing"): no charges until resumed, so not in MRR, renewals or expected revenue. */
  pausedAt?: Date | null;
  endedAt: Date | null;
  productName: string;
  contactId: string | null;
  buyer: string;
  email: string | null;
};

/** In a free trial: active, nothing paid yet, trial still running. */
export const inTrial = (p: Pick<PlanRow, "status" | "paidCount" | "trialEndsAt">, now: Date) => p.status === "active" && p.paidCount === 0 && !!p.trialEndsAt && p.trialEndsAt > now;

/** A plan's next charges, for renewals and expected revenue (failing and ended plans expect none). */
export function planForecast(p: PlanRow, now: Date): PlanForecast {
  return {
    amount: p.amount,
    interval: p.interval,
    intervalCount: p.intervalCount,
    nextChargeAt: p.status !== "active" ? null : inTrial(p, now) ? p.trialEndsAt : p.currentPeriodEnd,
    chargesLeft: p.totalCount === null ? null : Math.max(0, p.totalCount - p.paidCount),
    ending: p.cancelAtPeriodEnd,
  };
}

/**
 * The plan numbers: MRR from paying subscriptions (and what trials add when they convert), counts,
 * instalments still to come, renewals in the next 30 days, expected revenue, and plans that stopped
 * in the range (cancelled: lost MRR) or are failing now.
 */
export function planSummary(plans: PlanRow[], range: Pick<RevenueRange, "from" | "to">, now = new Date()) {
  const recurring = (p: PlanRow) => p.totalCount === null;
  const live = plans.filter((p) => p.status === "active" && !p.pausedAt);
  const paused = plans.filter((p) => p.status === "active" && !!p.pausedAt);
  const trials = live.filter((p) => inTrial(p, now));
  const paying = live.filter((p) => !inTrial(p, now));
  const mrr = Math.round(paying.filter(recurring).reduce((s, p) => s + (p.cancelAtPeriodEnd ? 0 : monthlyValue(p.amount, p.interval, p.intervalCount)), 0));
  const trialMrr = Math.round(trials.filter(recurring).reduce((s, p) => s + (p.cancelAtPeriodEnd ? 0 : monthlyValue(p.amount, p.interval, p.intervalCount)), 0));
  const failing = plans.filter((p) => p.status === "past_due");
  const instalments = plans.filter((p) => !recurring(p) && (p.status === "active" || p.status === "past_due"));
  const in30 = new Date(now.getTime() + 30 * 86_400_000);
  const renewals = live
    .flatMap((p) => {
      const at = expectedCharges(planForecast(p, now), now, in30)[0];
      return at ? [{ at, subscriptionId: p.id, contactId: p.contactId, buyer: p.buyer, email: p.email, product: p.productName, amount: p.amount, kind: inTrial(p, now) ? ("trial ends" as const) : recurring(p) ? ("renewal" as const) : ("instalment" as const) }] : [];
    })
    .sort((a, b) => a.at.getTime() - b.at.getTime());
  const inRange = (d: Date | null) => !!d && d >= range.from && d < range.to;
  const cancelled = plans.filter((p) => p.status === "cancelled" && inRange(p.endedAt));
  const completed = plans.filter((p) => p.status === "completed" && inRange(p.endedAt));
  const lostMrr = Math.round(cancelled.filter(recurring).reduce((s, p) => s + monthlyValue(p.amount, p.interval, p.intervalCount), 0));
  const atStart = paying.filter(recurring).length + cancelled.filter(recurring).length;
  return {
    mrr,
    arr: mrr * 12,
    trialMrr,
    activeSubscriptions: paying.filter(recurring).length,
    activeTrials: trials.length,
    instalmentPlans: instalments.length,
    pendingInstalments: instalments.reduce((s, p) => s + Math.max(0, (p.totalCount ?? 0) - p.paidCount) * p.amount, 0),
    renewals,
    expected: expectedRevenue(live.map((p) => planForecast(p, now)), now),
    stopped: {
      cancelled: cancelled.length,
      failing: failing.length,
      completed: completed.length,
      lostMrr,
      atRiskMrr: Math.round(failing.filter(recurring).reduce((s, p) => s + monthlyValue(p.amount, p.interval, p.intervalCount), 0)),
      churnRate: atStart ? Math.round((cancelled.filter(recurring).length / atStart) * 1000) / 10 : null,
      paused: paused.length,
      pausedMrr: Math.round(paused.filter(recurring).reduce((s, p) => s + monthlyValue(p.amount, p.interval, p.intervalCount), 0)),
      rows: [
        ...cancelled.map((p) => ({ ...p, why: "Cancelled" as const })),
        ...failing.map((p) => ({ ...p, why: "Payment failing" as const })),
        ...paused.map((p) => ({ ...p, why: "Paused" as const, endedAt: p.pausedAt ?? null })),
      ].map((p) => ({
        subscriptionId: p.id,
        contactId: p.contactId,
        buyer: p.buyer,
        product: p.productName,
        why: p.why,
        at: p.endedAt,
        monthly: p.totalCount === null ? Math.round(monthlyValue(p.amount, p.interval, p.intervalCount)) : 0,
      })),
    },
  };
}

const n = (v: unknown) => Number(v ?? 0);
const ts = (d: Date) => d.toISOString();
const name = sql`coalesce(nullif(trim(concat_ws(' ', c.first_name, c.last_name)), ''), nullif(x.customer ->> 'name', ''), c.email, x.customer ->> 'email', 'Buyer')`;

export type ProductRevenue = { productId: string | null; name: string; role: SalesRole; units: number; revenue: number; refunds: number };

/** Which orders (alias o) and plans (alias x) a revenue report covers. */
export type RevenueScope = { orders: SQL; plans: SQL };

const accountScope = (subAccountId: string): RevenueScope => ({ orders: sql`o.sub_account_id = ${subAccountId}`, plans: sql`x.sub_account_id = ${subAccountId}` });

export async function subAccountRevenue(tx: UserTx, subAccountId: string, range: RevenueRange, now = new Date()) {
  return revenueReport(tx, accountScope(subAccountId), range, now);
}

/** The same report, its independent parts side by side in their own transactions (each as the signed-in person, with RLS). */
export async function subAccountRevenueParallel(run: ReportRunner, subAccountId: string, range: RevenueRange, now = new Date()) {
  return revenueReportParallel(run, accountScope(subAccountId), range, now);
}

/**
 * Runs a report's independent parts: one after another in one transaction, or side by side, each in its own
 * transaction. Each statement reads its own snapshot either way (read committed), so the answer is the same.
 */
export type Parts = <T extends readonly unknown[]>(parts: { [K in keyof T]: (tx: UserTx) => Promise<T[K]> }) => Promise<T>;
export const oneAfterAnother =
  (tx: UserTx): Parts =>
  async (parts) => {
    const out: unknown[] = [];
    for (const part of parts) out.push(await part(tx));
    return out as never;
  };
export const sideBySide =
  (run: ReportRunner): Parts =>
  (parts) =>
    Promise.all(parts.map((part) => run(part))) as never;

/** The revenue numbers for any set of orders and plans (a client account, or an agency's client-plan sales). */
export async function revenueReport(tx: UserTx, scope: RevenueScope, range: RevenueRange, now = new Date()) {
  return revenueReportIn(oneAfterAnother(tx), scope, range, now);
}

export async function revenueReportParallel(run: ReportRunner, scope: RevenueScope, range: RevenueRange, now = new Date()) {
  return revenueReportIn(sideBySide(run), scope, range, now);
}

/** First the main currency (everything else depends on it), then three groups of queries that don't depend on each other. */
export async function revenueReportIn(parts: Parts, scope: RevenueScope, range: RevenueRange, now = new Date()) {
  const [cur] = await parts([(tx) => tx.execute<{ currency: string }>(sql`
    select o.currency from orders o where ${scope.orders} and o.paid_at is not null
    group by o.currency order by sum(o.amount) desc, (o.currency = 'INR') desc limit 5`)] as const);
  const currency = cur[0]?.currency ?? "INR";
  const otherCurrencies = cur.slice(1).map((r) => r.currency);
  const paid = (from: Date, to: Date) =>
    sql`${scope.orders} and o.currency = ${currency} and o.paid_at >= ${ts(from)}::timestamptz and o.paid_at < ${ts(to)}::timestamptz and o.status in ('paid', 'refunded')`;
  const refunded = (from: Date, to: Date) =>
    sql`r.currency = ${currency} and r.status = 'succeeded' and r.created_at >= ${ts(from)}::timestamptz and r.created_at < ${ts(to)}::timestamptz
      and exists (select 1 from orders o where o.id = r.order_id and ${scope.orders})`;

  const totals = async (tx: UserTx, from: Date, to: Date) => {
    const [t] = await tx.execute<Record<string, unknown>>(sql`
      select count(*) as orders, coalesce(sum(o.amount), 0) as gross, coalesce(sum(o.tax_amount), 0) as gst,
        coalesce(sum(o.amount) filter (where o.subscription_id is null), 0) as one_time,
        coalesce(sum(o.amount) filter (where o.subscription_id is not null), 0) as recurring,
        coalesce(sum(o.amount) filter (where o.subscription_seq = 1), 0) as first_charges,
        count(*) filter (where o.subscription_seq = 1) as subscriptions_sold,
        count(*) filter (where o.subscription_seq > 1) as renewals,
        (select coalesce(sum(r.amount), 0) from refunds r where ${refunded(from, to)}) as refunds,
        (select count(*) from refunds r where ${refunded(from, to)}) as refund_count
      from orders o where ${paid(from, to)}`);
    return {
      orders: n(t!.orders),
      gross: n(t!.gross),
      gst: n(t!.gst),
      oneTime: n(t!.one_time),
      recurring: n(t!.recurring),
      firstCharges: n(t!.first_charges),
      subscriptionsSold: n(t!.subscriptions_sold),
      renewals: n(t!.renewals),
      refunds: n(t!.refunds),
      refundCount: n(t!.refund_count),
    };
  };
  // Month on month (India time).
  const months = rangeMonths(range);
  const monthsFrom = istStart(`${months[0]}-01`);
  const monthQuery = sql`
    select m, sum(gross) as gross, sum(one_time) as one_time, sum(recurring) as recurring, sum(orders) as orders, sum(refunds) as refunds from (
      select to_char(o.paid_at at time zone ${IST}, 'YYYY-MM') as m, o.amount as gross, case when o.subscription_id is null then o.amount else 0 end as one_time,
        case when o.subscription_id is null then 0 else o.amount end as recurring, 1 as orders, 0 as refunds
      from orders o where ${paid(monthsFrom, range.to)}
      union all
      select to_char(r.created_at at time zone ${IST}, 'YYYY-MM'), 0, 0, 0, 0, r.amount from refunds r where ${refunded(monthsFrom, range.to)}
    ) t group by m`;

  // Products: the main product and the order bump are separate lines; refunds count against the main product.
  const productLines = async (tx: UserTx) => {
    const lines = await tx.execute<{ product_id: string | null; name: string; is_bump: boolean; units: unknown; revenue: unknown; refunds: unknown }>(sql`
      with o as (select o.* from orders o where ${paid(range.from, range.to)}),
      l as (
        select o.product_id, o.product_name as name, false as is_bump, o.amount - o.bump_amount as revenue, o.id as order_id from o
        union all
        select o.bump_product_id, coalesce(p.name, 'Order bump'), true, o.bump_amount, o.id from o left join products p on p.id = o.bump_product_id where o.bump_product_id is not null and o.bump_amount > 0
      ),
      rf as (select r.order_id, sum(r.amount) as amount from refunds r where ${refunded(range.from, range.to)} group by r.order_id),
      rfl as (select o.product_id, o.product_name as name, rf.amount from rf join orders o on o.id = rf.order_id)
      select product_id, max(name) as name, is_bump, sum(units) as units, sum(revenue) as revenue, sum(refunds) as refunds from (
        select product_id, name, is_bump, 1 as units, revenue, 0 as refunds from l
        union all select product_id, name, false, 0, 0, amount from rfl
      ) t group by product_id, is_bump order by sum(revenue) desc limit 200`);
    const lineIds = [...new Set(lines.flatMap((r) => (r.product_id ? [r.product_id] : [])))];
    const idList = lineIds.length ? sql.join(lineIds.map((id) => sql`${id}::uuid`), sql`, `) : sql`null::uuid`;
    const products = await tx.execute<{ id: string; sales_role: string | null; course_id: string | null; billing: string; bump_product_id: string | null }>(sql`
      select id, sales_role, course_id, billing, bump_product_id from products where id in (${idList})`);
    const bumpOf = await tx.execute<{ id: string }>(sql`select distinct bump_product_id as id from products where bump_product_id in (${idList})`);
    const l1 = await tx.execute<{ id: string }>(sql`select distinct settings ->> 'offerProductId' as id from funnels where settings ->> 'offerProductId' in (${lineIds.length ? sql.join(lineIds.map((id) => sql`${id}`), sql`, `) : sql`null`})`);
    return { lines, products, bumpOf, l1 };
  };
  const courseQuery = sql`
    select count(*) as n from orders o
    cross join lateral (values (o.product_id), (case when o.bump_amount > 0 then o.bump_product_id end)) v(pid)
    join products p on p.id = v.pid
    where ${paid(range.from, range.to)} and p.course_id is not null`;

  // Subscriptions and instalment plans.
  const planQuery = sql`
    select x.id, x.status, x.amount, x.interval, x.interval_count, x.total_count, x.paid_count, x.trial_ends_at, x.current_period_end, x.cancel_at_period_end, x.paused_at, x.ended_at,
      x.product_name, x.contact_id, ${name} as buyer, coalesce(c.email, x.customer ->> 'email') as email
    from subscriptions x left join contacts c on c.id = x.contact_id
    where ${scope.plans} and x.currency = ${currency}
      and (x.status in ('active', 'past_due') or (x.status in ('cancelled', 'completed') and x.ended_at >= ${ts(range.from)}::timestamptz))
    order by x.created_at desc limit 5000`;

  const [[cur0, prev], { lines, products, bumpOf, l1 }, [monthRows, [courses], planRows]] = await parts([
    async (tx: UserTx) => [await totals(tx, range.from, range.to), await totals(tx, range.previous.from, range.previous.to)] as const,
    productLines,
    async (tx: UserTx) => [await tx.execute<Record<string, unknown>>(monthQuery), await tx.execute<{ n: unknown }>(courseQuery), await tx.execute<Record<string, unknown>>(planQuery)] as const,
  ] as const);

  const byMonth = new Map(monthRows.map((r) => [String(r.m), r]));
  const monthly = months.map((m) => {
    const r = byMonth.get(m);
    const gross = n(r?.gross);
    const refunds = n(r?.refunds);
    return { month: m, gross, refunds, net: gross - refunds, oneTime: n(r?.one_time), recurring: n(r?.recurring), orders: n(r?.orders) };
  });

  const used = { l1: new Set(l1.map((r) => r.id)), bumps: new Set(bumpOf.map((r) => r.id)) };
  const productById = new Map(products.map((p) => [p.id, p]));
  const productRows: ProductRevenue[] = lines.map((r) => {
    const p = r.product_id ? productById.get(r.product_id) : undefined;
    return {
      productId: r.product_id,
      name: r.name,
      role: r.is_bump ? "bump" : p ? productRole({ id: p.id, salesRole: p.sales_role, courseId: p.course_id, billing: p.billing }, used) : "other",
      units: n(r.units),
      revenue: n(r.revenue),
      refunds: n(r.refunds),
    };
  });
  const roles = (Object.keys(SALES_ROLES) as SalesRole[])
    .map((role) => {
      const rows = productRows.filter((p) => p.role === role);
      return { role, label: SALES_ROLES[role], units: rows.reduce((s, p) => s + p.units, 0), revenue: rows.reduce((s, p) => s + p.revenue, 0), refunds: rows.reduce((s, p) => s + p.refunds, 0) };
    })
    .filter((r) => r.units || r.refunds);
  const plans: PlanRow[] = planRows.map((r) => ({
    id: String(r.id),
    status: String(r.status),
    amount: n(r.amount),
    interval: String(r.interval),
    intervalCount: n(r.interval_count),
    totalCount: r.total_count === null ? null : n(r.total_count),
    paidCount: n(r.paid_count),
    trialEndsAt: r.trial_ends_at ? new Date(r.trial_ends_at as string) : null,
    currentPeriodEnd: r.current_period_end ? new Date(r.current_period_end as string) : null,
    cancelAtPeriodEnd: Boolean(r.cancel_at_period_end),
    pausedAt: r.paused_at ? new Date(r.paused_at as string) : null,
    endedAt: r.ended_at ? new Date(r.ended_at as string) : null,
    productName: String(r.product_name),
    contactId: (r.contact_id as string | null) ?? null,
    buyer: String(r.buyer),
    email: (r.email as string | null) ?? null,
  }));

  const net = cur0.gross - cur0.refunds;
  const prevNet = prev.gross - prev.refunds;
  return {
    currency,
    otherCurrencies,
    range: { fromDay: range.fromDay, toDay: range.toDay, label: range.label, previous: range.previous },
    totals: { ...cur0, net, coursesSold: n(courses?.n), averageOrder: cur0.orders ? Math.round(cur0.gross / cur0.orders) : 0, netOfGst: cur0.gross - cur0.gst - cur0.refunds },
    previous: { ...prev, net: prevNet },
    changes: { gross: change(cur0.gross, prev.gross), net: change(net, prevNet), orders: change(cur0.orders, prev.orders), refunds: change(cur0.refunds, prev.refunds) },
    monthly,
    products: productRows,
    roles,
    plans: planSummary(plans, range, now),
    asOf: istDay(now),
  };
}
export type SubAccountRevenue = Awaited<ReturnType<typeof subAccountRevenue>>;

/** Paid orders in the range for the CSV (India time): a client account's, or any scope's. */
export async function revenueOrdersCsvRows(tx: UserTx, scopeOrSubAccount: string | RevenueScope, range: RevenueRange) {
  const scope = typeof scopeOrSubAccount === "string" ? sql`o.sub_account_id = ${scopeOrSubAccount}` : scopeOrSubAccount.orders;
  const rows = await tx.execute<Record<string, unknown>>(sql`
    select to_char(x.paid_at at time zone ${IST}, 'YYYY-MM-DD HH24:MI') as paid, ${name} as buyer, coalesce(c.email, x.customer ->> 'email') as email,
      x.product_name, bp.name as bump, x.subscription_seq, x.subscription_id, x.currency, x.amount, x.bump_amount, x.tax_amount, x.refunded_amount, x.status
    from (select o.* from orders o where ${scope}) x left join contacts c on c.id = x.contact_id left join products bp on bp.id = x.bump_product_id
    where x.paid_at >= ${ts(range.from)}::timestamptz and x.paid_at < ${ts(range.to)}::timestamptz and x.status in ('paid', 'refunded')
    order by x.paid_at limit 20000`);
  const money = (v: unknown) => (n(v) / 100).toFixed(2);
  return [
    ["Paid (IST)", "Buyer", "Email", "Product", "Order bump", "Type", "Currency", "Amount", "Of which order bump", "Of which GST", "Refunded", "Status"],
    ...rows.map((r) => [
      String(r.paid),
      String(r.buyer),
      (r.email as string | null) ?? "",
      String(r.product_name),
      (r.bump as string | null) ?? "",
      r.subscription_id ? (n(r.subscription_seq) <= 1 ? "Subscription: first payment" : `Subscription: payment ${n(r.subscription_seq)}`) : "One-time",
      String(r.currency),
      money(r.amount),
      money(r.bump_amount),
      money(r.tax_amount),
      money(r.refunded_amount),
      r.status === "refunded" ? "Refunded" : n(r.refunded_amount) > 0 ? "Partly refunded" : "Paid",
    ]),
  ];
}
