import type { UserTx } from "@asr/db";
import { sql, type SQL } from "drizzle-orm";
import { planSummary, productRole, saasScope, SALES_ROLES, type PlanRow, type SalesRole } from "../src";
import type { PAUSE_REASONS } from "../src/saas";
import { change, IST, istDay, istStart, rangeMonths, type RevenueRange } from "../src/revenue-range";

/** The revenue reports as of #289, copied unchanged, so the new ones (parts side by side) can be compared with them. */

const n = (v: unknown) => Number(v ?? 0);
const ts = (d: Date) => d.toISOString();
const name = sql`coalesce(nullif(trim(concat_ws(' ', c.first_name, c.last_name)), ''), nullif(x.customer ->> 'name', ''), c.email, x.customer ->> 'email', 'Buyer')`;

type ProductRevenue = { productId: string | null; name: string; role: SalesRole; units: number; revenue: number; refunds: number };

type RevenueScope = { orders: SQL; plans: SQL };

export async function legacySubAccountRevenue(tx: UserTx, subAccountId: string, range: RevenueRange, now = new Date()) {
  return legacyRevenueReport(tx, { orders: sql`o.sub_account_id = ${subAccountId}`, plans: sql`x.sub_account_id = ${subAccountId}` }, range, now);
}

export async function legacyRevenueReport(tx: UserTx, scope: RevenueScope, range: RevenueRange, now = new Date()) {
  const cur = await tx.execute<{ currency: string }>(sql`
    select o.currency from orders o where ${scope.orders} and o.paid_at is not null
    group by o.currency order by sum(o.amount) desc, (o.currency = 'INR') desc limit 5`);
  const currency = cur[0]?.currency ?? "INR";
  const otherCurrencies = cur.slice(1).map((r) => r.currency);
  const paid = (from: Date, to: Date) =>
    sql`${scope.orders} and o.currency = ${currency} and o.paid_at >= ${ts(from)}::timestamptz and o.paid_at < ${ts(to)}::timestamptz and o.status in ('paid', 'refunded')`;
  const refunded = (from: Date, to: Date) =>
    sql`r.currency = ${currency} and r.status = 'succeeded' and r.created_at >= ${ts(from)}::timestamptz and r.created_at < ${ts(to)}::timestamptz
      and exists (select 1 from orders o where o.id = r.order_id and ${scope.orders})`;

  const totals = async (from: Date, to: Date) => {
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
  const [cur0, prev] = await Promise.all([totals(range.from, range.to), totals(range.previous.from, range.previous.to)]);

  // Month on month (India time).
  const months = rangeMonths(range);
  const monthsFrom = istStart(`${months[0]}-01`);
  const monthRows = await tx.execute<Record<string, unknown>>(sql`
    select m, sum(gross) as gross, sum(one_time) as one_time, sum(recurring) as recurring, sum(orders) as orders, sum(refunds) as refunds from (
      select to_char(o.paid_at at time zone ${IST}, 'YYYY-MM') as m, o.amount as gross, case when o.subscription_id is null then o.amount else 0 end as one_time,
        case when o.subscription_id is null then 0 else o.amount end as recurring, 1 as orders, 0 as refunds
      from orders o where ${paid(monthsFrom, range.to)}
      union all
      select to_char(r.created_at at time zone ${IST}, 'YYYY-MM'), 0, 0, 0, 0, r.amount from refunds r where ${refunded(monthsFrom, range.to)}
    ) t group by m`);
  const byMonth = new Map(monthRows.map((r) => [String(r.m), r]));
  const monthly = months.map((m) => {
    const r = byMonth.get(m);
    const gross = n(r?.gross);
    const refunds = n(r?.refunds);
    return { month: m, gross, refunds, net: gross - refunds, oneTime: n(r?.one_time), recurring: n(r?.recurring), orders: n(r?.orders) };
  });

  // Products: the main product and the order bump are separate lines; refunds count against the main product.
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
  const [courses] = await tx.execute<{ n: unknown }>(sql`
    select count(*) as n from orders o
    cross join lateral (values (o.product_id), (case when o.bump_amount > 0 then o.bump_product_id end)) v(pid)
    join products p on p.id = v.pid
    where ${paid(range.from, range.to)} and p.course_id is not null`);

  // Subscriptions and instalment plans.
  const planRows = await tx.execute<Record<string, unknown>>(sql`
    select x.id, x.status, x.amount, x.interval, x.interval_count, x.total_count, x.paid_count, x.trial_ends_at, x.current_period_end, x.cancel_at_period_end, x.ended_at,
      x.product_name, x.contact_id, ${name} as buyer, coalesce(c.email, x.customer ->> 'email') as email
    from subscriptions x left join contacts c on c.id = x.contact_id
    where ${scope.plans} and x.currency = ${currency}
      and (x.status in ('active', 'past_due') or (x.status in ('cancelled', 'completed') and x.ended_at >= ${ts(range.from)}::timestamptz))
    order by x.created_at desc limit 5000`);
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
export async function legacyAgencySaasRevenue(tx: UserTx, agencyId: string, range: RevenueRange, now = new Date()) {
  const revenue = await legacyRevenueReport(tx, saasScope(agencyId), range, now);
  const inRange = (col: string, from: Date, to: Date) => sql`${sql.raw(col)} >= ${ts(from)}::timestamptz and ${sql.raw(col)} < ${ts(to)}::timestamptz`;
  const [a] = await tx.execute<Record<string, unknown>>(sql`
    select count(*) as clients,
      count(*) filter (where ${inRange("created_at", range.from, range.to)}) as new_clients,
      count(*) filter (where ${inRange("created_at", range.previous.from, range.previous.to)}) as prev_new_clients,
      count(*) filter (where billing_paused_at <= ${ts(now)}::timestamptz) as paused,
      count(*) filter (where billing_paused_at > ${ts(now)}::timestamptz) as in_grace,
      count(*) filter (where billing_subscription_id is not null) as on_subscription,
      count(*) filter (where status = 'suspended') as suspended
    from sub_accounts where agency_id = ${agencyId} and kind = 'client' and deleted_at is null`); // archived ones are in the trash
  const [sold] = await tx.execute<Record<string, unknown>>(sql`
    select count(*) filter (where ${inRange("created_at", range.from, range.to)}) as sold,
      count(*) filter (where ${inRange("created_at", range.previous.from, range.previous.to)}) as prev_sold
    from client_onboardings where agency_id = ${agencyId} and source = 'checkout' and status = 'created'`);
  const byPlan = await tx.execute<{ name: string; accounts: unknown; paused: unknown }>(sql`
    select coalesce(p.name, 'No plan') as name, count(*) as accounts, count(*) filter (where s.billing_paused_at <= ${ts(now)}::timestamptz) as paused
    from sub_accounts s left join plans p on p.id = s.plan_id
    where s.agency_id = ${agencyId} and s.kind = 'client' and s.deleted_at is null group by 1 order by 2 desc, 1 limit 50`);
  const paused = await tx.execute<{ id: string; name: string; reason: string | null; at: string; plan: string | null }>(sql`
    select s.id, s.name, s.billing_pause_reason as reason, s.billing_paused_at as at, p.name as plan
    from sub_accounts s left join plans p on p.id = s.plan_id
    where s.agency_id = ${agencyId} and s.kind = 'client' and s.deleted_at is null and s.billing_paused_at is not null
    order by s.billing_paused_at desc limit 200`);
  const clientsSold = n(sold?.sold);
  return {
    ...revenue,
    clients: {
      total: n(a?.clients),
      new: n(a?.new_clients),
      previousNew: n(a?.prev_new_clients),
      sold: clientsSold,
      previousSold: n(sold?.prev_sold),
      soldChange: change(clientsSold, n(sold?.prev_sold)),
      paused: n(a?.paused),
      inGrace: n(a?.in_grace),
      onSubscription: n(a?.on_subscription),
      suspended: n(a?.suspended),
    },
    byPlan: byPlan.map((r) => ({ name: r.name, accounts: n(r.accounts), paused: n(r.paused) })),
    paused: paused.map((r) => ({
      subAccountId: r.id,
      name: r.name,
      reason: (r.reason as keyof typeof PAUSE_REASONS | null) ?? null,
      at: new Date(r.at),
      upcoming: new Date(r.at) > now,
      plan: r.plan,
    })),
  };
}
