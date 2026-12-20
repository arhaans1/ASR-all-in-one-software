import type { UserTx } from "@asr/db";
import { sql, type SQL } from "drizzle-orm";
import { metaTouch, orderTouchOf, type AttributionModel } from "./attribution";
import { appResultsRange } from "./meta-ads-agency";
import { metaInsightsTotals, type MetaSpendGroup } from "./meta-insights";
import { dealsWithReach, reachedStages } from "./meta-deal-reach";
import { stageKey, type MetaMetricInput } from "./meta-metric-catalog";

/**
 * The unified Meta + CRM strip (docs/META_ADS.md "Ads to revenue"): Meta's spend next to every outcome the app records,
 * whatever an ad account's result setting says. Leads (new contacts), appointments (booked, and showed), and sales
 * (paid orders, revenue before refunds, won deals) over the same dates, each also counted "from Meta ads" by the
 * attribution model: first touch (the first ad click the tracker saw) or last touch. Read as the person (RLS): a module
 * they can't see counts as zero. Amounts in different currencies are never added together.
 */

export type AdsFunnelCrm = {
  model: AttributionModel;
  /** The orders' main currency (most revenue; INR when none). Revenue and won deals are counted in it. */
  currency: string;
  leads: number;
  leadsFromAds: number;
  /** Appointments made in the range (not waiting for payment), and those that took place in it and were marked showed. */
  booked: number;
  bookedFromAds: number;
  showed: number;
  showedFromAds: number;
  /** Paid orders in the range (main currency), the distinct customers behind those from ads, amounts in minor units. */
  sales: number;
  salesFromAds: number;
  customersFromAds: number;
  revenue: number;
  revenueFromAds: number;
  /** Deals won in the range, and their values in the main currency (minor units). */
  wonDeals: number;
  wonDealsFromAds: number;
  wonValue: number;
  wonValueFromAds: number;
  /** From Meta ads: appointments in the range marked no-show; deals added in the range, still open, lost (values in minor units). */
  noShowsFromAds: number;
  newDealsFromAds: number;
  newDealValueFromAds: number;
  openDealsFromAds: number;
  openValueFromAds: number;
  lostDealsFromAds: number;
  lostValueFromAds: number;
  /** Deals from Meta ads added in the range that reached each stage, by stage key (only when asked for). */
  stagesFromAds?: Record<string, { deals: number; value: number }>;
};

const n = (v: unknown) => Number(v ?? 0);

/** The app's leads, appointments, sales and won deals for a client account over a range (India days; lifetime when empty). */
export async function adsFunnelCrm(tx: UserTx, subAccountId: string, range: { since: string; until: string }, model: AttributionModel = "first", opts: { stages?: boolean } = {}): Promise<AdsFunnelCrm> {
  const { from, to } = appResultsRange(range.since, range.until);
  const within = (col: SQL) => (from && to ? sql`(${col} >= ${from.toISOString()}::timestamptz and ${col} < ${to.toISOString()}::timestamptz)` : sql`(${col} is not null)`);
  const contactAds = metaTouch(sql`c.custom_fields`, model);
  const [r] = await tx.execute<Record<string, unknown>>(sql`
    with o as materialized (
      select o.amount, o.currency, coalesce(o.contact_id::text, o.id::text) as customer, ${metaTouch(orderTouchOf(model), model)} as ads
      from orders o left join contacts c on c.id = o.contact_id and c.sub_account_id = o.sub_account_id
      where o.sub_account_id = ${subAccountId} and o.status in ('paid', 'refunded') and ${within(sql`o.paid_at`)}),
    cur as (select coalesce((select currency from o group by currency order by sum(amount) desc, (currency = 'INR') desc limit 1), 'INR') as currency),
    l as (
      select count(*) as leads, count(*) filter (where ${contactAds}) as leads_ads
      from contacts c where c.sub_account_id = ${subAccountId} and ${within(sql`c.created_at`)}),
    a as (
      select count(*) filter (where ${within(sql`a.created_at`)}) as booked,
        count(*) filter (where ${within(sql`a.created_at`)} and c.id is not null and ${contactAds}) as booked_ads,
        count(*) filter (where a.status = 'completed' and ${within(sql`a.starts_at`)}) as showed,
        count(*) filter (where a.status = 'completed' and ${within(sql`a.starts_at`)} and c.id is not null and ${contactAds}) as showed_ads,
        count(*) filter (where a.status = 'no_show' and ${within(sql`a.starts_at`)} and c.id is not null and ${contactAds}) as no_shows_ads
      from appointments a left join contacts c on c.id = a.contact_id and c.sub_account_id = a.sub_account_id
      where a.sub_account_id = ${subAccountId} and a.status <> 'pending_payment' and (${within(sql`a.created_at`)} or ${within(sql`a.starts_at`)})),
    s as (
      select count(*) as sales, count(*) filter (where ads) as sales_ads, count(distinct customer) filter (where ads) as customers_ads,
        coalesce(sum(amount), 0) as revenue, coalesce(sum(amount) filter (where ads), 0) as revenue_ads
      from o where currency = (select currency from cur)),
    w as (
      select count(*) as won, count(*) filter (where c.id is not null and ${contactAds}) as won_ads,
        coalesce(sum(round(op.value * 100)) filter (where op.currency = (select currency from cur)), 0) as won_value,
        coalesce(sum(round(op.value * 100)) filter (where op.currency = (select currency from cur) and c.id is not null and ${contactAds}), 0) as won_value_ads
      from opportunities op left join contacts c on c.id = op.contact_id and c.sub_account_id = op.sub_account_id
      where op.sub_account_id = ${subAccountId} and op.status = 'won' and ${within(sql`op.won_at`)}),
    d as (
      select count(*) as new_ads, coalesce(sum(d.val), 0) as new_value_ads,
        count(*) filter (where d.status = 'open') as open_ads, coalesce(sum(d.val) filter (where d.status = 'open'), 0) as open_value_ads,
        count(*) filter (where d.status in ('lost', 'abandoned')) as lost_ads, coalesce(sum(d.val) filter (where d.status in ('lost', 'abandoned')), 0) as lost_value_ads
      from (${dealsWithReach(subAccountId, within, sql`(select currency from cur)`)}) d
      join contacts c on c.id = d.contact_id and c.sub_account_id = ${subAccountId}
      where ${contactAds})
    select (select currency from cur) as currency, l.*, a.*, s.*, w.*, d.* from l, a, s, w, d`);
  const currency = String(r?.currency ?? "INR");
  let stagesFromAds: Record<string, { deals: number; value: number }> | undefined;
  if (opts.stages) {
    const rows = await tx.execute<{ stage_id: string; n: number; value: number }>(sql`
      select st.id::text as stage_id, count(*)::int as n, coalesce(sum(d.val), 0)::float8 as value
      from (${dealsWithReach(subAccountId, within, sql`${currency}`)}) d
      join contacts c on c.id = d.contact_id and c.sub_account_id = ${subAccountId}
      ${reachedStages}
      where ${contactAds}
      group by st.id`);
    stagesFromAds = {};
    for (const row of rows) {
      const k = stageKey(row.stage_id);
      const prev = stagesFromAds[k] ?? { deals: 0, value: 0 };
      stagesFromAds[k] = { deals: prev.deals + n(row.n), value: prev.value + n(row.value) };
    }
  }
  return {
    model,
    currency,
    leads: n(r?.leads),
    leadsFromAds: n(r?.leads_ads),
    booked: n(r?.booked),
    bookedFromAds: n(r?.booked_ads),
    showed: n(r?.showed),
    showedFromAds: n(r?.showed_ads),
    sales: n(r?.sales),
    salesFromAds: n(r?.sales_ads),
    customersFromAds: n(r?.customers_ads),
    revenue: n(r?.revenue),
    revenueFromAds: n(r?.revenue_ads),
    wonDeals: n(r?.won),
    wonDealsFromAds: n(r?.won_ads),
    wonValue: n(r?.won_value),
    wonValueFromAds: n(r?.won_value_ads),
    noShowsFromAds: n(r?.no_shows_ads),
    newDealsFromAds: n(r?.new_ads),
    newDealValueFromAds: n(r?.new_value_ads),
    openDealsFromAds: n(r?.open_ads),
    openValueFromAds: n(r?.open_value_ads),
    lostDealsFromAds: n(r?.lost_ads),
    lostValueFromAds: n(r?.lost_value_ads),
    ...(stagesFromAds ? { stagesFromAds } : {}),
  };
}

export type AdsFunnel = {
  crm: AdsFunnelCrm;
  /** The spend the cost metrics use: in the orders' currency when the ads spend in it, else the biggest spender's. */
  spend: MetaSpendGroup | null;
  /** Spend in other currencies: shown, but not used for costs or ROAS (it can't be added to the rest). */
  otherSpend: MetaSpendGroup[];
  /** Spend ÷ leads from Meta ads (the app's), and spend ÷ leads Meta reports. */
  costPerLead: number | null;
  costPerMetaLead: number | null;
  /** Spend ÷ appointments booked from Meta ads. */
  costPerBooking: number | null;
  /** Spend ÷ paying customers from Meta ads. */
  cac: number | null;
  /** Revenue from Meta ads (paid orders, before refunds) ÷ spend, and on all revenue; only in the same currency. */
  trueRoas: number | null;
  roasAll: number | null;
};

const per = (spend: number | null | undefined, count: number) => (spend != null && spend > 0 && count > 0 ? spend / count : null);

/** Works out the strip's costs and ROAS from the app's numbers and Meta's spend per currency. */
export function adsFunnel(crm: AdsFunnelCrm, spendGroups: MetaSpendGroup[]): AdsFunnel {
  const groups = spendGroups.filter((g) => g.spend > 0 || g.metaLeads > 0 || g.metaPurchases > 0);
  const same = groups.find((g) => g.currency.toUpperCase() === crm.currency.toUpperCase());
  const spend = same ?? [...groups].sort((a, b) => b.spend - a.spend)[0] ?? null;
  const sameCurrency = !!spend && spend.currency.toUpperCase() === crm.currency.toUpperCase();
  const roas = (minor: number) => (sameCurrency && spend!.spend > 0 ? minor / 100 / spend!.spend : null);
  return {
    crm,
    spend,
    otherSpend: groups.filter((g) => g !== spend),
    costPerLead: per(spend?.spend, crm.leadsFromAds),
    costPerMetaLead: per(spend?.spend, spend?.metaLeads ?? 0),
    costPerBooking: per(spend?.spend, crm.bookedFromAds),
    cac: per(spend?.spend, crm.customersFromAds),
    trueRoas: roas(crm.revenueFromAds),
    roasAll: roas(crm.revenue),
  };
}

/**
 * The Overview's KPI cards (docs/META_ADS.md "Metrics, cards and columns"): the spend group the costs use, and the CRM's
 * results from Meta ads by the attribution model, as the metric catalog takes them.
 */
export function adsFunnelInput(f: AdsFunnel): MetaMetricInput {
  const s = f.spend;
  const crm = f.crm;
  return {
    currency: s?.currency ?? crm.currency,
    crmCurrency: crm.currency,
    spend: s?.spend ?? 0,
    impressions: s?.impressions ?? 0,
    reach: s?.reach ?? 0,
    clicks: s?.clicks ?? 0,
    linkClicks: s?.linkClicks ?? 0,
    outboundClicks: s?.outboundClicks ?? 0,
    uniqueOutboundClicks: s?.uniqueOutboundClicks ?? 0,
    metaLeads: s?.metaLeads ?? 0,
    metaPurchases: s?.metaPurchases ?? 0,
    metaPurchaseValue: s?.metaPurchaseValue ?? 0,
    metaAddToCart: s?.addToCart ?? 0,
    video: s?.video ?? { plays3s: 0, p25: 0, p50: 0, p75: 0, p100: 0, thruplay: 0 },
    crm: {
      leads: crm.leadsFromAds,
      booked: crm.bookedFromAds,
      showed: crm.showedFromAds,
      sales: crm.salesFromAds,
      customers: crm.customersFromAds,
      revenue: crm.revenueFromAds,
      wonDeals: crm.wonDealsFromAds,
      wonValue: crm.wonValueFromAds,
      noShows: crm.noShowsFromAds,
      newDeals: crm.newDealsFromAds,
      newDealValue: crm.newDealValueFromAds,
      openDeals: crm.openDealsFromAds,
      openValue: crm.openValueFromAds,
      lostDeals: crm.lostDealsFromAds,
      lostValue: crm.lostValueFromAds,
      ...(crm.stagesFromAds ? { stages: crm.stagesFromAds } : {}),
    },
  };
}

/**
 * An account's totals as the metric catalog takes them (KPI cards, custom metric previews): the CRM's results from Meta
 * ads by the model and Meta's stored daily numbers for the ad accounts given (all linked ones when left out). RLS applies.
 */
export async function metaMetricTotals(
  tx: UserTx,
  subAccountId: string,
  range: { since: string; until: string },
  model: AttributionModel = "first",
  opts: { adAccountIds?: string[]; stages?: boolean } = {},
): Promise<MetaMetricInput> {
  const [crm, stored] = await Promise.all([adsFunnelCrm(tx, subAccountId, range, model, { stages: opts.stages }), metaInsightsTotals(tx, subAccountId, range, opts.adAccountIds)]);
  return adsFunnelInput(adsFunnel(crm, stored.groups));
}
