import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { toCsv } from "./contacts";
import type { ReportDays } from "./reports";

/**
 * A funnel's orders (docs/FUNNELS.md "Sales"), GoHighLevel's funnel Sales list: every payment the funnel made in the
 * last 7, 30 or 90 days (the account's time zone), newest first. An order is the funnel's when it is for one of the
 * funnel's products (a checkout step's product, else the funnel's product), when the buyer opened one of the funnel's
 * pages before paying (the same rule as the Stats tab's sales), or when it is an upsell / downsell taken after one of
 * those. Read as the signed-in person (RLS): without the Payments module there are no orders to see.
 */

export type FunnelSaleVia = "product" | "page" | "offer";

export type FunnelSale = {
  orderId: string;
  paidAt: string;
  status: "paid" | "refunded";
  productName: string;
  /** Upsell or downsell taken after another order. */
  offerStep: "upsell" | "downsell" | null;
  /** The amount paid, in the smallest unit (paise), and what was refunded of it. */
  amount: number;
  refunded: number;
  currency: string;
  contactId: string | null;
  buyerName: string | null;
  buyerEmail: string | null;
  via: FunnelSaleVia;
  /** The step it counts for: the checkout step of its product, or the first funnel page the buyer opened. */
  stepName: string | null;
  /** The ad or campaign the buyer came from (the order's own tracking). */
  source: string | null;
  campaign: string | null;
  ad: string | null;
};

export type FunnelSales = {
  days: ReportDays;
  orders: FunnelSale[];
  /** Over every order in the range (not only the ones listed). */
  totals: { orders: number; refunds: number; net: Record<string, number> };
  /** More orders than the limit: the list is the newest ones. */
  more: boolean;
};

export async function funnelSales(tx: UserTx, subAccountId: string, funnelId: string, days: ReportDays, limit = 200): Promise<FunnelSales> {
  const max = Math.max(1, Math.min(1000, Math.floor(limit)));
  const tz = sql`coalesce((select nullif(timezone, '') from public.sub_accounts where id = ${subAccountId}), 'Asia/Kolkata')`;
  const rows = await tx.execute<{
    id: string;
    paid_at: string;
    status: "paid" | "refunded";
    product_name: string;
    offer_step: "upsell" | "downsell" | null;
    amount: number;
    refunded: number;
    currency: string;
    contact_id: string | null;
    buyer_name: string | null;
    buyer_email: string | null;
    via: FunnelSaleVia;
    step_name: string | null;
    source: string | null;
    campaign: string | null;
    ad: string | null;
    total: number;
    total_refunds: number;
    total_net: Record<string, number> | null;
  }>(sql`
    with w as materialized (
      select (((now() at time zone ${tz})::date - (${days}::int - 1))::timestamp at time zone ${tz}) as since),
    f as (select id, settings, assets from public.funnels where id = ${funnelId} and sub_account_id = ${subAccountId}),
    st as (select s.id, s.name, s.kind, s.page_id, s.ref_id, s.position from public.funnel_steps s join f on f.id = s.funnel_id),
    -- The funnel's products: each checkout step's (else the funnel's product), the funnel's product, the template's product.
    prod as (
      select coalesce(st.ref_id::text, nullif((select settings ->> 'offerProductId' from f), '')) as product_id, st.name as step_name, st.position
        from st where st.kind = 'checkout'
      union all select nullif((select settings ->> 'offerProductId' from f), ''), null, 1000000
      union all select nullif((select assets ->> 'productId' from f), ''), null, 1000001),
    paid as materialized (
      select o.* from public.orders o
      where o.sub_account_id = ${subAccountId} and o.status in ('paid', 'refunded') and o.paid_at >= (select since from w)),
    -- Buyers who opened a funnel page (first view in the range or the day before their payment), by visitor id.
    v as materialized (
      select x.visitor_id::text as vid, x.first_at, st.name as step_name, st.position
      from public.page_visits x join st on st.page_id = x.page_id
      where x.sub_account_id = ${subAccountId} and x.first_at >= (select since from w) - interval '1 day'),
    direct as (
      select o.id, 'product'::text as via,
        (select p.step_name from prod p where p.product_id = o.product_id::text order by p.position limit 1) as step_name
      from paid o where o.product_id::text in (select product_id from prod where product_id is not null)
      union all
      select o.id, 'page', (select v.step_name from v where v.vid = o.tracking ->> 'visitor_id' and v.first_at <= o.paid_at order by v.first_at, v.position limit 1)
      from paid o where o.tracking ->> 'visitor_id' is not null
        and exists (select 1 from v where v.vid = o.tracking ->> 'visitor_id' and v.first_at <= o.paid_at)),
    mine as (
      select distinct on (id) id, via, step_name from direct order by id, (via = 'page')),
    -- Upsells and downsells taken after one of those.
    allx as (
      select id, via, step_name from mine
      union all
      select o.id, 'offer', null from paid o where o.parent_order_id in (select id from mine) and o.id not in (select id from mine)),
    tot as (
      select count(*)::int as n, count(*) filter (where o.refunded_amount > 0)::int as refunds,
        (select jsonb_object_agg(t.currency, t.net) from (
          select o2.currency, sum(o2.amount - o2.refunded_amount)::bigint as net from allx a2 join paid o2 on o2.id = a2.id group by o2.currency) t) as net
      from allx a join paid o on o.id = a.id)
    select o.id, o.paid_at, o.status, o.product_name, o.offer_step, o.amount, o.refunded_amount as refunded, o.currency,
      o.contact_id,
      coalesce(nullif(trim(concat_ws(' ', c.first_name, c.last_name)), ''), nullif(o.customer ->> 'name', '')) as buyer_name,
      coalesce(c.email, nullif(o.customer ->> 'email', '')) as buyer_email,
      a.via, a.step_name,
      nullif(o.tracking ->> 'utm_source', '') as source,
      nullif(o.tracking ->> 'utm_campaign', '') as campaign,
      coalesce(nullif(o.tracking ->> 'utm_ad', ''), nullif(o.tracking ->> 'utm_adset', '')) as ad,
      tot.n as total, tot.refunds as total_refunds, tot.net as total_net
    from allx a join paid o on o.id = a.id cross join tot
    left join public.contacts c on c.id = o.contact_id and c.sub_account_id = o.sub_account_id
    order by o.paid_at desc, o.id
    limit ${max + 1}`);
  const orders = rows.slice(0, max).map(
    (r): FunnelSale => ({
      orderId: r.id,
      paidAt: new Date(r.paid_at).toISOString(),
      status: r.status,
      productName: r.product_name,
      offerStep: r.offer_step,
      amount: Number(r.amount),
      refunded: Number(r.refunded),
      currency: r.currency,
      contactId: r.contact_id,
      buyerName: r.buyer_name,
      buyerEmail: r.buyer_email,
      via: r.via,
      stepName: r.step_name,
      source: r.source,
      campaign: r.campaign,
      ad: r.ad,
    }),
  );
  const first = rows[0];
  const totals = {
    orders: Number(first?.total ?? 0),
    refunds: Number(first?.total_refunds ?? 0),
    net: Object.fromEntries(Object.entries(first?.total_net ?? {}).map(([k, v]) => [k, Number(v)])),
  };
  return { days, orders, totals, more: rows.length > max };
}

/** The list as CSV: amounts in rupees (or the currency's main unit), dates in the account's time zone. */
export function funnelSalesCsv(s: FunnelSales, timeZone: string): string {
  const day = (iso: string) =>
    new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso)).replace(",", "");
  return toCsv([
    ["Paid at", "Buyer", "Email", "Product", "Upsell / downsell", "Amount", "Refunded", "Currency", "Status", "Counted from", "Step", "Source", "Campaign", "Ad", "Order id"],
    ...s.orders.map((o) => [
      day(o.paidAt),
      o.buyerName,
      o.buyerEmail,
      o.productName,
      o.offerStep,
      (o.amount / 100).toFixed(2),
      (o.refunded / 100).toFixed(2),
      o.currency,
      o.status,
      o.via,
      o.stepName,
      o.source,
      o.campaign,
      o.ad,
      o.orderId,
    ]),
  ]);
}
