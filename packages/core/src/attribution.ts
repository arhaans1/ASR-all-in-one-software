import type { UserTx } from "@asr/db";
import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { META_UTM_SOURCES } from "./meta-ads-agency";
import type { ReportDays } from "./reports";

/**
 * The attribution report (docs/REPORTING.md "Attribution"): new leads, paid sales and revenue, and won deals for a
 * client account over the last 7, 30 or 90 days, grouped by where the contact came from: their first touch (the first
 * ad click or campaign visit the tracker saw) or their last one. Read-only, as the signed-in person (RLS): a module the
 * viewer can't see counts as zero. Also the deals closed in the range, with the reasons deals were lost.
 */

export const ATTRIBUTION_MODELS = { first: "First touch", last: "Last touch" } as const;
export type AttributionModel = keyof typeof ATTRIBUTION_MODELS;
export const ATTRIBUTION_GROUPS = { source: "Source", source_medium: "Source / medium", campaign: "Campaign", ad: "Ad" } as const;
export type AttributionGroup = keyof typeof ATTRIBUTION_GROUPS;

export const attributionModel = (v: unknown): AttributionModel => z.enum(["first", "last"]).catch("first").parse(v);
export const attributionGroup = (v: unknown): AttributionGroup => z.enum(["source", "source_medium", "campaign", "ad"]).catch("source").parse(v);

/** Labels for contacts and orders the tracker knows nothing about. */
export const NO_TRACKING = "(no tracking)";

export type AttributionRow = {
  label: string;
  leads: number;
  sales: number;
  /** Paid orders' amounts in the report's currency, in paise (before refunds). */
  revenue: number;
  wonDeals: number;
  /** Won deals' values, in paise. */
  wonValue: number;
};

export type AttributionReport = {
  days: ReportDays;
  model: AttributionModel;
  group: AttributionGroup;
  /** The currency with the most paid revenue in the range (INR when none); other currencies aren't counted. */
  currency: string;
  rows: AttributionRow[];
  totals: Omit<AttributionRow, "label">;
  /** Deals closed in the range: won (by the day they were won) and lost or abandoned (by when they last changed). */
  outcomes: { won: number; wonValue: number; lost: number; abandoned: number; reasons: { reason: string; count: number }[] };
};

/** Most groups shown; the rest are added together as "Everything else". */
const MAX_ROWS = 50;

/**
 * One touch value from tracking (a contact's custom fields, or an order's tracking): the first-touch field (first_x)
 * then the latest one (x) for the first-touch model, the other way round for the last-touch model.
 */
function pick(t: SQL, key: string, model: AttributionModel) {
  const first = sql`nullif(btrim(${t} ->> ${`first_${key}`}), '')`;
  const last = sql`nullif(btrim(${t} ->> ${key}), '')`;
  return model === "first" ? sql`coalesce(${first}, ${last})` : sql`coalesce(${last}, ${first})`;
}

/**
 * Where the touch came from: its utm_source, else the ad network of a click id (fbclid, gclid, msclkid), else the
 * first referrer's site, else "(no tracking)". Lower-cased so "Facebook" and "facebook" are one source.
 */
function sourceOf(t: SQL, model: AttributionModel) {
  const host = sql`nullif(lower(substring(${t} ->> 'initial_referrer' from '^[a-z]+://(?:www\\.)?([^/:?#]+)')), '')`;
  return sql`lower(coalesce(${pick(t, "utm_source", model)},
    case when ${pick(t, "fbclid", model)} is not null then 'facebook' when ${pick(t, "gclid", model)} is not null then 'google'
      when ${pick(t, "msclkid", model)} is not null then 'bing' end,
    ${host}, ${NO_TRACKING}))`;
}

function labelOf(t: SQL, model: AttributionModel, group: AttributionGroup) {
  const source = sourceOf(t, model);
  switch (group) {
    case "source":
      return source;
    case "source_medium":
      return sql`${source} || ' / ' || coalesce(lower(${pick(t, "utm_medium", model)}), '(none)')`;
    case "campaign":
      return sql`coalesce(${pick(t, "utm_campaign", model)}, '(no campaign)') || ' · ' || ${source}`;
    case "ad":
      return sql`coalesce(${pick(t, "utm_ad", model)}, ${pick(t, "utm_content", model)}, '(no ad)') || ' · ' || ${source}`;
  }
}

const n = (v: unknown) => Number(v ?? 0);

/**
 * The tracking an order is attributed with (orders `o` joined to their contact `c`): for last touch the order's own
 * tracking (the visit that bought) when it has one, else the contact's; for first touch the contact's, else the order's.
 */
export function orderTouchOf(model: AttributionModel): SQL {
  return model === "last"
    ? sql`case when o.tracking ?| array['utm_source', 'fbclid', 'gclid', 'msclkid'] then o.tracking else coalesce(c.custom_fields, o.tracking) end`
    : sql`case when c.id is not null then c.custom_fields else o.tracking end`;
}

/** One tracking value of a touch by the model (first_x then x for first touch, the other way round for last touch). */
export function touchValue(t: SQL, key: string, model: AttributionModel): SQL {
  return pick(t, key, model);
}

/** Did this touch (first or last, by the model) come from a Meta ad: a Facebook / Instagram utm_source or an fbclid. */
export function metaTouch(t: SQL, model: AttributionModel): SQL {
  const sources = sql.join(META_UTM_SOURCES.map((s) => sql`${s}`), sql`, `);
  return sql`(lower(coalesce(${pick(t, "utm_source", model)}, '')) in (${sources}) or ${pick(t, "fbclid", model)} is not null)`;
}

export async function attributionReport(
  tx: UserTx,
  subAccountId: string,
  days: ReportDays,
  opts: { model?: AttributionModel; group?: AttributionGroup } = {},
): Promise<AttributionReport> {
  const model = opts.model ?? "first";
  const group = opts.group ?? "source";
  const tz = sql`coalesce((select nullif(timezone, '') from sub_accounts where id = ${subAccountId}), 'Asia/Kolkata')`;
  const since = sql`(((now() at time zone ${tz})::date - (${days} - 1))::timestamp at time zone ${tz})`;
  // An order's own tracking (the visit that bought) is its last touch when it has one; otherwise the contact's.
  const orderTouch = orderTouchOf(model);
  const [r] = await tx.execute<Record<string, unknown>>(sql`
    with o as materialized (
      select o.amount, o.currency, ${labelOf(orderTouch, model, group)} as label
      from orders o left join contacts c on c.id = o.contact_id and c.sub_account_id = o.sub_account_id
      where o.sub_account_id = ${subAccountId} and o.status in ('paid', 'refunded') and o.paid_at >= ${since}),
    cur as (select coalesce((select currency from o group by currency order by sum(amount) desc, (currency = 'INR') desc limit 1), 'INR') as currency),
    l as (
      select ${labelOf(sql`c.custom_fields`, model, group)} as label, count(*) as leads
      from contacts c where c.sub_account_id = ${subAccountId} and c.created_at >= ${since} group by 1),
    s as (select label, count(*) as sales, sum(amount) as revenue from o where currency = (select currency from cur) group by 1),
    w as (
      select ${labelOf(sql`c.custom_fields`, model, group)} as label, count(*) as won, sum(round(op.value * 100)) as won_value
      from opportunities op join contacts c on c.id = op.contact_id and c.sub_account_id = op.sub_account_id
      where op.sub_account_id = ${subAccountId} and op.status = 'won' and op.won_at >= ${since} group by 1),
    g as (
      select coalesce(l.label, s.label, w.label) as label, coalesce(l.leads, 0) as leads, coalesce(s.sales, 0) as sales,
        coalesce(s.revenue, 0) as revenue, coalesce(w.won, 0) as won, coalesce(w.won_value, 0) as won_value
      from l full join s on s.label = l.label full join w on w.label = coalesce(l.label, s.label)),
    closed as (
      select status, value, lost_reason from opportunities
      where sub_account_id = ${subAccountId} and ((status = 'won' and won_at >= ${since}) or (status in ('lost', 'abandoned') and updated_at >= ${since})))
    select (select currency from cur) as currency,
      (select coalesce(json_agg(json_build_object('label', label, 'leads', leads, 'sales', sales, 'revenue', revenue, 'won', won, 'won_value', won_value)
        order by revenue desc, leads desc, won_value desc, label), '[]') from g) as rows,
      (select count(*) filter (where status = 'won') from closed) as won,
      (select coalesce(sum(round(value * 100)) filter (where status = 'won'), 0) from closed) as won_value,
      (select count(*) filter (where status = 'lost') from closed) as lost,
      (select count(*) filter (where status = 'abandoned') from closed) as abandoned,
      (select coalesce(json_agg(json_build_object('reason', reason, 'count', count) order by count desc, reason), '[]')
        from (select coalesce(min(nullif(btrim(lost_reason), '')), '(no reason given)') as reason, count(*) as count
          from closed where status = 'lost' group by lower(btrim(coalesce(lost_reason, ''))) order by 2 desc, 1 limit 10) x) as reasons`);
  const all = (r!.rows as Record<string, unknown>[]).map((x) => ({
    label: String(x.label),
    leads: n(x.leads),
    sales: n(x.sales),
    revenue: n(x.revenue),
    wonDeals: n(x.won),
    wonValue: n(x.won_value),
  }));
  const rows = all.slice(0, MAX_ROWS);
  const rest = all.slice(MAX_ROWS);
  if (rest.length) {
    rows.push(rest.reduce((a, x) => ({ ...a, leads: a.leads + x.leads, sales: a.sales + x.sales, revenue: a.revenue + x.revenue, wonDeals: a.wonDeals + x.wonDeals, wonValue: a.wonValue + x.wonValue }), {
      label: `Everything else (${rest.length})`,
      leads: 0,
      sales: 0,
      revenue: 0,
      wonDeals: 0,
      wonValue: 0,
    }));
  }
  const totals = all.reduce((a, x) => ({ leads: a.leads + x.leads, sales: a.sales + x.sales, revenue: a.revenue + x.revenue, wonDeals: a.wonDeals + x.wonDeals, wonValue: a.wonValue + x.wonValue }), {
    leads: 0,
    sales: 0,
    revenue: 0,
    wonDeals: 0,
    wonValue: 0,
  });
  return {
    days,
    model,
    group,
    currency: String(r!.currency ?? "INR"),
    rows,
    totals,
    outcomes: {
      won: n(r!.won),
      wonValue: n(r!.won_value),
      lost: n(r!.lost),
      abandoned: n(r!.abandoned),
      reasons: (r!.reasons as { reason: string; count: unknown }[]).map((x) => ({ reason: x.reason, count: n(x.count) })),
    },
  };
}

/** The report as table rows for a CSV (one row per group, money in rupees); the route escapes the cells. */
export function attributionTable(r: AttributionReport): (string | number)[][] {
  const rupees = (p: number) => Math.round(p) / 100;
  return [
    [ATTRIBUTION_GROUPS[r.group], "Leads", "Sales", `Revenue (${r.currency})`, "Won deals", "Won value"],
    ...r.rows.map((x) => [x.label, x.leads, x.sales, rupees(x.revenue), x.wonDeals, rupees(x.wonValue)]),
  ];
}
