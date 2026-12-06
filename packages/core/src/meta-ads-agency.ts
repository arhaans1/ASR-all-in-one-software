import type { UserTx } from "@asr/db";
import { sql, type SQL } from "drizzle-orm";
import type { MetaLink } from "./meta-ads";
import { addDaysIso, ISO_DATE } from "./meta-ads-metrics";
import { istStart } from "./revenue-range";

/**
 * The agency's Meta Ads view (docs/META_ADS.md "Agency view"): each client account's status in the list, and the
 * app's own leads, sales and revenue next to Meta's spend, so the team sees ROAS from real orders.
 */

export type MetaClientState = "linked" | "not_linked" | "token_issue";

/**
 * Linked, not linked, or a connection problem (the client's own token expired, or the agency's token is missing) for
 * the ad accounts linked to a client account. `accounts` defaults to the link's first account.
 */
export function metaClientState(
  link: Pick<MetaLink, "adAccountId" | "tokenHint" | "tokenExpiresAt"> | null | undefined,
  agencyConnected: boolean,
  now = new Date(),
  accounts?: { source: string }[],
): { state: MetaClientState; note: string } {
  const list = accounts ?? (link?.adAccountId ? [{ source: link.tokenHint ? "client" : "agency" }] : []);
  if (!list.length) return { state: "not_linked", note: link?.tokenHint ? "Own Meta connection, no ad account picked" : "No ad account linked" };
  const own = list.some((a) => a.source === "client");
  const agency = list.some((a) => a.source !== "client");
  const count = list.length > 1 ? `${list.length} ad accounts · ` : "";
  if (own && (!link?.tokenHint || (link.tokenExpiresAt && link.tokenExpiresAt.getTime() <= now.getTime()))) return { state: "token_issue", note: `${count}The client's Facebook connection has expired` };
  if (agency && !agencyConnected) return { state: "token_issue", note: `${count}The agency's Meta token isn't connected` };
  return { state: "linked", note: count + (own && agency ? "Client's and agency's Meta connections" : own ? "Client's own Meta connection" : "Agency's Meta connection") };
}

/** utm_source values that mean the visit came from a Meta ad. */
export const META_UTM_SOURCES = ["facebook", "fb", "instagram", "ig", "meta", "messenger", "an", "audience_network"] as const;

/** Did this tracking (a contact's custom fields, or an order's tracking) come from a Meta ad? */
const fromMeta = (col: SQL) => {
  const sources = sql.join(META_UTM_SOURCES.map((s) => sql`${s}`), sql`, `);
  return sql`(coalesce(${col} ->> 'fbclid', '') <> '' or lower(coalesce(${col} ->> 'utm_source', '')) in (${sources}) or lower(coalesce(${col} ->> 'first_utm_source', '')) in (${sources}))`;
};

export type MetaAppResults = {
  /** The main currency of the orders counted (the one with the most revenue; INR when none). */
  currency: string;
  /** New contacts in the range, and those whose tracking shows a Meta ad (fbclid or a Facebook / Instagram utm_source). */
  leads: number;
  leadsFromAds: number;
  /** Paid orders in the range (main currency), and those from a Meta ad. */
  sales: number;
  salesFromAds: number;
  /** Their amounts in minor units (paise), before refunds. */
  revenue: number;
  revenueFromAds: number;
};

/** The range as instants: India days, until inclusive. Lifetime when since/until are empty. */
export function appResultsRange(since: string, until: string): { from: Date | null; to: Date | null } {
  if (!ISO_DATE.test(since) || !ISO_DATE.test(until)) return { from: null, to: null };
  return { from: istStart(since), to: istStart(addDaysIso(until, 1)) };
}

/** The app's own leads, sales and revenue for a client account over a Meta report's range (RLS applies). */
export async function metaAppResults(tx: UserTx, subAccountId: string, range: { since: string; until: string }): Promise<MetaAppResults> {
  return (await metaAppResultsMany(tx, [subAccountId], range)).get(subAccountId)!;
}

/** The same for several client accounts in one statement (the agency's all-clients summary). RLS applies. */
export async function metaAppResultsMany(tx: UserTx, subAccountIds: string[], range: { since: string; until: string }): Promise<Map<string, MetaAppResults>> {
  const out = new Map<string, MetaAppResults>();
  if (!subAccountIds.length) return out;
  const { from, to } = appResultsRange(range.since, range.until);
  const within = (col: SQL) => (from && to ? sql`${col} >= ${from.toISOString()}::timestamptz and ${col} < ${to.toISOString()}::timestamptz` : sql`${col} is not null`);
  const ids = sql`array[${sql.join(subAccountIds.map((id) => sql`${id}::uuid`), sql`, `)}]`;
  const rows = await tx.execute<Record<string, unknown>>(sql`
    with c as (
      select c.sub_account_id, count(*) as leads, count(*) filter (where ${fromMeta(sql`c.custom_fields`)}) as leads_ads
      from contacts c where c.sub_account_id = any(${ids}) and ${within(sql`c.created_at`)}
      group by c.sub_account_id
    ),
    o as (
      select o.sub_account_id, o.currency, count(*) as sales, count(*) filter (where ${fromMeta(sql`o.tracking`)}) as sales_ads,
        coalesce(sum(o.amount), 0) as revenue, coalesce(sum(o.amount) filter (where ${fromMeta(sql`o.tracking`)}), 0) as revenue_ads
      from orders o
      where o.sub_account_id = any(${ids}) and o.status in ('paid', 'refunded') and ${within(sql`o.paid_at`)}
      group by o.sub_account_id, o.currency
    ),
    cur as (select distinct on (sub_account_id) sub_account_id, currency from o order by sub_account_id, revenue desc, (currency = 'INR') desc)
    select s.id, coalesce(c.leads, 0) as leads, coalesce(c.leads_ads, 0) as leads_ads, coalesce(cur.currency, 'INR') as currency,
      coalesce(o.sales, 0) as sales, coalesce(o.sales_ads, 0) as sales_ads, coalesce(o.revenue, 0) as revenue, coalesce(o.revenue_ads, 0) as revenue_ads
    from unnest(${ids}) as s(id)
    left join c on c.sub_account_id = s.id
    left join cur on cur.sub_account_id = s.id
    left join o on o.sub_account_id = s.id and o.currency = cur.currency`);
  const n = (v: unknown) => Number(v ?? 0);
  for (const row of rows) {
    out.set(String(row.id), {
      currency: String(row.currency ?? "INR"),
      leads: n(row.leads),
      leadsFromAds: n(row.leads_ads),
      sales: n(row.sales),
      salesFromAds: n(row.sales_ads),
      revenue: n(row.revenue),
      revenueFromAds: n(row.revenue_ads),
    });
  }
  return out;
}

/** ROAS from the app's orders: revenue ÷ Meta spend, when both are in the same currency and something was spent. */
export function appRoas(revenueMinor: number, spend: number | null | undefined, ordersCurrency: string, adCurrency: string): number | null {
  if (!spend || spend <= 0 || ordersCurrency.toUpperCase() !== adCurrency.toUpperCase()) return null;
  return revenueMinor / 100 / spend;
}
