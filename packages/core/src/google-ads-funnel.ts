import type { UserTx } from "@asr/db";
import { sql, type SQL } from "drizzle-orm";
import { orderTouchOf, touchValue, type AttributionModel } from "./attribution";
import type { GoogleAdsSpendGroup } from "./google-ads-insights";
import { appResultsRange } from "./meta-ads-agency";

/**
 * Google Ads in Reporting's "Ads to revenue" (docs/GOOGLE_ADS.md "Ads to revenue"): Google + YouTube spend next to the
 * leads, appointments and sales that came from Google ads, by the same first / last touch model as Meta. Read as the
 * person (RLS). Amounts in different currencies are never added together: Google's spend is compared with the orders
 * only in their currency, and Meta + Google make one "All ads" total only when both spend in it.
 */

/** utm_source values that mean a Google or YouTube ad. */
export const GOOGLE_UTM_SOURCES = ["google", "googleads", "google_ads", "google-ads", "adwords", "gads", "youtube", "yt"] as const;

/** Did this touch come from a Google ad: a Google / YouTube utm_source, or a Google click id (gclid, gbraid, wbraid). */
export function googleTouch(t: SQL, model: AttributionModel): SQL {
  const sources = sql.join(GOOGLE_UTM_SOURCES.map((s) => sql`${s}`), sql`, `);
  return sql`(lower(coalesce(${touchValue(t, "utm_source", model)}, '')) in (${sources})
    or ${touchValue(t, "gclid", model)} is not null or ${touchValue(t, "gbraid", model)} is not null or ${touchValue(t, "wbraid", model)} is not null)`;
}

export type GoogleAdsCrm = {
  model: AttributionModel;
  /** The orders' currency the revenue is counted in (the same one Meta's strip uses). */
  currency: string;
  leadsFromAds: number;
  bookedFromAds: number;
  salesFromAds: number;
  customersFromAds: number;
  /** Minor units, before refunds. */
  revenueFromAds: number;
};

const num = (v: unknown) => Number(v ?? 0);

/** Leads, appointments and paid orders from Google ads in the range (orders in `currency` only). */
export async function googleAdsCrm(tx: UserTx, subAccountId: string, range: { since: string; until: string }, model: AttributionModel, currency: string): Promise<GoogleAdsCrm> {
  const { from, to } = appResultsRange(range.since, range.until);
  const within = (col: SQL) => (from && to ? sql`(${col} >= ${from.toISOString()}::timestamptz and ${col} < ${to.toISOString()}::timestamptz)` : sql`(${col} is not null)`);
  const fromAds = googleTouch(sql`c.custom_fields`, model);
  const [r] = await tx.execute<Record<string, unknown>>(sql`
    with o as materialized (
      select o.amount, coalesce(o.contact_id::text, o.id::text) as customer, ${googleTouch(orderTouchOf(model), model)} as ads
      from orders o left join contacts c on c.id = o.contact_id and c.sub_account_id = o.sub_account_id
      where o.sub_account_id = ${subAccountId} and o.status in ('paid', 'refunded') and o.currency = ${currency} and ${within(sql`o.paid_at`)}),
    l as (select count(*) filter (where ${fromAds}) as leads from contacts c where c.sub_account_id = ${subAccountId} and ${within(sql`c.created_at`)}),
    a as (
      select count(*) as booked from appointments a join contacts c on c.id = a.contact_id and c.sub_account_id = a.sub_account_id
      where a.sub_account_id = ${subAccountId} and a.status <> 'pending_payment' and ${within(sql`a.created_at`)} and ${fromAds}),
    s as (select count(*) filter (where ads) as sales, count(distinct customer) filter (where ads) as customers, coalesce(sum(amount) filter (where ads), 0) as revenue from o)
    select l.leads, a.booked, s.sales, s.customers, s.revenue from l, a, s`);
  return {
    model,
    currency,
    leadsFromAds: num(r?.leads),
    bookedFromAds: num(r?.booked),
    salesFromAds: num(r?.sales),
    customersFromAds: num(r?.customers),
    revenueFromAds: num(r?.revenue),
  };
}

export type GoogleAdsFunnel = {
  crm: GoogleAdsCrm;
  /** The group the costs use: Google's spend in the orders' currency, else the biggest spender's. */
  spend: GoogleAdsSpendGroup | null;
  /** Spend in other currencies: shown, never added in. */
  otherSpend: GoogleAdsSpendGroup[];
  costPerLead: number | null;
  costPerBooking: number | null;
  cac: number | null;
  /** Revenue from Google ads ÷ Google spend, only in the same currency. */
  trueRoas: number | null;
};

const per = (spend: number | null | undefined, count: number) => (spend != null && spend > 0 && count > 0 ? spend / count : null);

export function googleAdsFunnel(crm: GoogleAdsCrm, groups: GoogleAdsSpendGroup[]): GoogleAdsFunnel {
  const live = groups.filter((g) => g.cost > 0 || g.conversions > 0 || g.impressions > 0);
  const same = live.find((g) => g.currency.toUpperCase() === crm.currency.toUpperCase());
  const spend = same ?? [...live].sort((a, b) => b.cost - a.cost)[0] ?? null;
  const sameCurrency = !!spend && spend.currency.toUpperCase() === crm.currency.toUpperCase();
  return {
    crm,
    spend,
    otherSpend: live.filter((g) => g !== spend),
    costPerLead: per(spend?.cost, crm.leadsFromAds),
    costPerBooking: per(spend?.cost, crm.bookedFromAds),
    cac: per(spend?.cost, crm.customersFromAds),
    trueRoas: sameCurrency && spend!.cost > 0 ? crm.revenueFromAds / 100 / spend!.cost : null,
  };
}

/**
 * Meta + Google spend in one currency (the orders'), and the blended ROAS of the revenue both brought in. Null when
 * neither spends in that currency; a network spending in another currency is left out (never converted).
 */
export function combinedAdSpend(
  currency: string,
  meta: { currency: string; spend: number }[],
  google: { currency: string; cost: number }[],
  revenueFromAds: { meta: number; google: number },
): { currency: string; meta: number; google: number; total: number; blendedRoas: number | null } | null {
  const cur = currency.toUpperCase();
  const m = meta.filter((g) => g.currency.toUpperCase() === cur).reduce((s, g) => s + g.spend, 0);
  const g = google.filter((x) => x.currency.toUpperCase() === cur).reduce((s, x) => s + x.cost, 0);
  const total = m + g;
  if (total <= 0) return null;
  return { currency: cur, meta: m, google: g, total, blendedRoas: (revenueFromAds.meta + revenueFromAds.google) / 100 / total };
}
