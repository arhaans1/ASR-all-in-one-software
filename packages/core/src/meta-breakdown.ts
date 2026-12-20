import type { UserTx } from "@asr/db";
import { sql, type SQL } from "drizzle-orm";
import { metaTouch, orderTouchOf, touchValue, type AttributionModel } from "./attribution";
import { appResultsRange } from "./meta-ads-agency";
import { ISO_DATE } from "./meta-ads-metrics";

/**
 * Meta Ads drill-down (docs/META_ADS.md "Drill-down" and "Creatives"): the stored daily insights (meta_daily_insights)
 * added up per campaign, ad set or ad, next to the CRM's leads, appointments, sales and won deals that came from those
 * ads by the attribution model (first or last touch). A CRM result is matched by the ad's id in its tracking
 * (utm_campaign_id / utm_id, utm_adset_id, utm_ad_id), else by name (utm_campaign, utm_adset / utm_term,
 * utm_ad / utm_content) when exactly one campaign, ad set or ad has that name. Read as the person (RLS): Meta Ads or
 * Reporting for the numbers, and each CRM module they can see. Money in different currencies is never added together.
 */

export const META_LEVELS = { campaign: "Campaigns", adset: "Ad sets", ad: "Ads", creative: "Creatives" } as const;
export type MetaLevel = keyof typeof META_LEVELS;
export const metaLevel = (v: unknown): MetaLevel | null => (typeof v === "string" && v in META_LEVELS ? (v as MetaLevel) : null);

/** What rows can be sorted by; costs sort cheapest first, everything else biggest first. Empty values go last. */
export const META_BREAKDOWN_SORTS = {
  spend: "Spend",
  true_roas: "True ROAS",
  revenue: "Revenue",
  crm_leads: "CRM leads",
  cpl: "CPL",
  cost_per_booking: "Cost per booking",
  cac: "CAC",
  sales: "Sales",
  booked: "Appointments",
  meta_leads: "Meta leads",
  impressions: "Impressions",
  clicks: "Clicks",
  ctr: "CTR",
  unique_outbound_ctr: "Unique outbound CTR",
  cpm: "CPM",
  hook_rate: "3-second view rate",
  p25_rate: "25% watched",
  p50_rate: "50% watched",
  p75_rate: "75% watched",
  p100_rate: "100% watched",
  thruplay_rate: "ThruPlay rate",
} as const;
export type MetaBreakdownSort = keyof typeof META_BREAKDOWN_SORTS;
export const metaBreakdownSort = (v: unknown): MetaBreakdownSort => (typeof v === "string" && v in META_BREAKDOWN_SORTS ? (v as MetaBreakdownSort) : "spend");
const ASCENDING = new Set<MetaBreakdownSort>(["cpl", "cost_per_booking", "cac", "cpm"]);

export type MetaCrmCounts = {
  leads: number;
  booked: number;
  showed: number;
  sales: number;
  customers: number;
  /** Paid orders' amounts in the CRM currency, minor units (before refunds). */
  revenue: number;
  wonDeals: number;
  /** Won deals' values in the CRM currency, minor units. */
  wonValue: number;
};

export type MetaCreative = {
  creativeId: string | null;
  thumbnailUrl: string | null;
  imageUrl: string | null;
  previewUrl: string | null;
  body: string | null;
  title: string | null;
  callToAction: string | null;
  objectType: string | null;
  isVideo: boolean;
};

export type MetaBreakdownRow = {
  level: MetaLevel;
  /** The campaign, ad set or ad id (Meta's). */
  id: string;
  name: string;
  adAccountId: string;
  currency: string;
  /** ACTIVE, PAUSED, … (an ad's effective status; a campaign or ad set is ACTIVE when one of its ads is). */
  status: string | null;
  campaignId: string | null;
  campaignName: string | null;
  adsetId: string | null;
  adsetName: string | null;
  /** How many ads it has (campaigns and ad sets). */
  ads: number;
  spend: number;
  impressions: number;
  /** Daily reach added up (Meta's reach over several days can't be added exactly). */
  reach: number;
  clicks: number;
  linkClicks: number;
  outboundClicks: number;
  uniqueOutboundClicks: number;
  /** Percentages. */
  ctr: number | null;
  uniqueOutboundCtr: number | null;
  cpm: number | null;
  metaLeads: number;
  metaPurchases: number;
  metaPurchaseValue: number;
  crm: MetaCrmCounts;
  /** Spend ÷ CRM leads, ÷ appointments booked, ÷ paying customers (in the row's currency). */
  cpl: number | null;
  costPerBooking: number | null;
  cac: number | null;
  /** CRM revenue ÷ spend, only when both are in the same currency. */
  trueRoas: number | null;
  video: {
    plays3s: number;
    p25: number;
    p50: number;
    p75: number;
    p100: number;
    thruplay: number;
    /** 3-second plays ÷ impressions; the rest ÷ 3-second plays (percentages). */
    hookRate: number | null;
    p25Rate: number | null;
    p50Rate: number | null;
    p75Rate: number | null;
    p100Rate: number | null;
    thruplayRate: number | null;
  };
  creative: MetaCreative | null;
};

export type MetaBreakdownTotal = {
  currency: string;
  spend: number;
  impressions: number;
  reach: number;
  clicks: number;
  uniqueOutboundClicks: number;
  metaLeads: number;
  ctr: number | null;
  uniqueOutboundCtr: number | null;
  cpm: number | null;
};

export type MetaBreakdown = {
  level: MetaLevel;
  model: AttributionModel;
  /** The CRM's currency (the orders' main one; INR when none). Revenue and won deals are in it. */
  crmCurrency: string;
  rows: MetaBreakdownRow[];
  /** Rows before the limit. */
  count: number;
  /** Meta's numbers per currency over the rows shown (filters applied). */
  totals: MetaBreakdownTotal[];
  /** CRM results from Meta ads over the rows shown, and those no campaign / ad set / ad here could be matched to. */
  crm: MetaCrmCounts;
  unmatched: MetaCrmCounts | null;
  campaign: { id: string; name: string } | null;
  adset: { id: string; name: string } | null;
};

export type MetaBreakdownOptions = {
  since: string;
  until: string;
  level: MetaLevel;
  model?: AttributionModel;
  campaignId?: string | null;
  adsetId?: string | null;
  status?: "active" | "all";
  q?: string | null;
  sort?: MetaBreakdownSort;
  adAccountIds?: string[];
  limit?: number;
};

type AdRow = {
  ad_account_id: string;
  ad_id: string;
  ad_name: string | null;
  campaign_id: string | null;
  campaign_name: string | null;
  adset_id: string | null;
  adset_name: string | null;
  status: string | null;
  currency: string | null;
  spend: number;
  impressions: number;
  reach: number;
  clicks: number;
  link_clicks: number;
  outbound: number;
  unique_outbound: number;
  meta_leads: number;
  meta_purchases: number;
  meta_purchase_value: number;
  v3: number;
  v25: number;
  v50: number;
  v75: number;
  v100: number;
  thruplay: number;
  effective_status: string | null;
  creative_id: string | null;
  thumbnail_url: string | null;
  image_url: string | null;
  preview_url: string | null;
  body: string | null;
  title: string | null;
  call_to_action_type: string | null;
  object_type: string | null;
  video_id: string | null;
};

type CrmGroup = {
  kind: "lead" | "booked" | "showed" | "sale" | "won";
  campaign_id: string | null;
  campaign_name: string | null;
  adset_id: string | null;
  adset_name: string | null;
  ad_id: string | null;
  ad_name: string | null;
  n: number;
  amount: number;
  customers: string[] | null;
};

const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const per = (spend: number, count: number) => (spend > 0 && count > 0 ? spend / count : null);
const pct = (part: number, whole: number) => (whole > 0 ? (part / whole) * 100 : null);
const emptyCrm = (): MetaCrmCounts => ({ leads: 0, booked: 0, showed: 0, sales: 0, customers: 0, revenue: 0, wonDeals: 0, wonValue: 0 });
const lower = (v: string | null | undefined) => (v ? v.trim().toLowerCase() : "");

/** The stored insights per ad (ever, so names and parents are known), with the range's sums and the ad's creative. */
async function adRows(tx: UserTx, subAccountId: string, since: string, until: string, adAccountIds?: string[]): Promise<AdRow[]> {
  const inRange = ISO_DATE.test(since) && ISO_DATE.test(until) ? sql`(i.date >= ${since}::date and i.date <= ${until}::date)` : sql`true`;
  const accounts = adAccountIds ? (adAccountIds.length ? sql`and i.ad_account_id in (${sql.join(adAccountIds.map((a) => sql`${a}`), sql`, `)})` : sql`and false`) : sql``;
  const latest = (col: string) => sql`(array_agg(${sql.raw(`i.${col}`)} order by i.date desc) filter (where ${sql.raw(`i.${col}`)} is not null))[1]`;
  const sum = (col: string) => sql`coalesce(sum(${sql.raw(`i.${col}`)}) filter (where ${inRange}), 0)::float8`;
  return tx.execute<AdRow>(sql`
    select i.ad_account_id, i.ad_id,
      ${latest("ad_name")} as ad_name, ${latest("campaign_id")} as campaign_id, ${latest("campaign_name")} as campaign_name,
      ${latest("adset_id")} as adset_id, ${latest("adset_name")} as adset_name, ${latest("status")} as status, max(i.currency) as currency,
      ${sum("spend")} as spend, ${sum("impressions")} as impressions, ${sum("reach")} as reach, ${sum("clicks")} as clicks,
      ${sum("inline_link_clicks")} as link_clicks, ${sum("outbound_clicks")} as outbound, ${sum("unique_outbound_clicks")} as unique_outbound,
      ${sum("meta_leads")} as meta_leads, ${sum("meta_purchases")} as meta_purchases, ${sum("meta_purchase_value")} as meta_purchase_value,
      ${sum("video_3s_plays")} as v3, ${sum("video_p25_watched")} as v25, ${sum("video_p50_watched")} as v50,
      ${sum("video_p75_watched")} as v75, ${sum("video_p100_watched")} as v100, ${sum("video_thruplay")} as thruplay,
      max(c.effective_status) as effective_status, max(c.creative_id) as creative_id, max(c.thumbnail_url) as thumbnail_url,
      max(c.image_url) as image_url, max(c.preview_url) as preview_url, max(c.body) as body, max(c.title) as title,
      max(c.call_to_action_type) as call_to_action_type, max(c.object_type) as object_type, max(c.video_id) as video_id
    from meta_daily_insights i
    left join meta_ad_creatives c on c.sub_account_id = i.sub_account_id and c.ad_account_id = i.ad_account_id and c.ad_id = i.ad_id
    where i.sub_account_id = ${subAccountId} ${accounts}
    group by i.ad_account_id, i.ad_id
    limit 20000`);
}

/** The CRM's results from Meta ads in the range, grouped by the campaign, ad set and ad their tracking names. */
async function crmGroups(tx: UserTx, subAccountId: string, since: string, until: string, model: AttributionModel): Promise<{ currency: string; groups: CrmGroup[] }> {
  const { from, to } = appResultsRange(since, until);
  const within = (col: SQL) => (from && to ? sql`(${col} >= ${from.toISOString()}::timestamptz and ${col} < ${to.toISOString()}::timestamptz)` : sql`(${col} is not null)`);
  const v = (key: string) => touchValue(sql`ev.t`, key, model);
  const rows = await tx.execute<CrmGroup & { currency: string }>(sql`
    with cur as (
      select coalesce((select o.currency from orders o where o.sub_account_id = ${subAccountId} and o.status in ('paid', 'refunded') and ${within(sql`o.paid_at`)}
        group by o.currency order by sum(o.amount) desc, (o.currency = 'INR') desc limit 1), 'INR') as currency),
    ev as (
      select 'lead'::text as kind, c.custom_fields as t, null::text as customer, 0::numeric as amount
        from contacts c where c.sub_account_id = ${subAccountId} and ${within(sql`c.created_at`)}
      union all
      select 'booked', c.custom_fields, null, 0 from appointments a join contacts c on c.id = a.contact_id and c.sub_account_id = a.sub_account_id
        where a.sub_account_id = ${subAccountId} and a.status <> 'pending_payment' and ${within(sql`a.created_at`)}
      union all
      select 'showed', c.custom_fields, null, 0 from appointments a join contacts c on c.id = a.contact_id and c.sub_account_id = a.sub_account_id
        where a.sub_account_id = ${subAccountId} and a.status = 'completed' and ${within(sql`a.starts_at`)}
      union all
      select 'sale', ${orderTouchOf(model)}, coalesce(o.contact_id::text, o.id::text), o.amount
        from orders o left join contacts c on c.id = o.contact_id and c.sub_account_id = o.sub_account_id
        where o.sub_account_id = ${subAccountId} and o.status in ('paid', 'refunded') and ${within(sql`o.paid_at`)} and o.currency = (select currency from cur)
      union all
      select 'won', c.custom_fields, null, case when op.currency = (select currency from cur) then round(op.value * 100) else 0 end
        from opportunities op join contacts c on c.id = op.contact_id and c.sub_account_id = op.sub_account_id
        where op.sub_account_id = ${subAccountId} and op.status = 'won' and ${within(sql`op.won_at`)})
    select (select currency from cur) as currency, ev.kind,
      coalesce(${v("utm_campaign_id")}, ${v("utm_id")}) as campaign_id, ${v("utm_campaign")} as campaign_name,
      ${v("utm_adset_id")} as adset_id, coalesce(${v("utm_adset")}, ${v("utm_term")}) as adset_name,
      ${v("utm_ad_id")} as ad_id, coalesce(${v("utm_ad")}, ${v("utm_content")}) as ad_name,
      count(*)::int as n, coalesce(sum(ev.amount), 0)::float8 as amount,
      array_agg(distinct ev.customer) filter (where ev.customer is not null) as customers
    from ev where ev.t is not null and ${metaTouch(sql`ev.t`, model)}
    group by 2, 3, 4, 5, 6, 7, 8
    limit 50000`);
  const currency = rows[0]?.currency ?? (await tx.execute<{ currency: string }>(sql`
    select coalesce((select o.currency from orders o where o.sub_account_id = ${subAccountId} and o.status in ('paid', 'refunded') and ${within(sql`o.paid_at`)}
      group by o.currency order by sum(o.amount) desc, (o.currency = 'INR') desc limit 1), 'INR') as currency`))[0]?.currency ?? "INR";
  return { currency, groups: rows.map((r) => ({ ...r, n: num(r.n), amount: num(r.amount) })) };
}

type Entity = { key: string; id: string; name: string | null; adAccountId: string; campaign: string | null; adset: string | null };

/** Where a CRM group belongs: its ad (by id, else by a unique name), else its ad set, else its campaign. */
function resolver(ads: AdRow[]) {
  const byId = { ad: new Map<string, Entity>(), adset: new Map<string, Entity>(), campaign: new Map<string, Entity>() };
  const byName = { ad: new Map<string, Entity[]>(), adset: new Map<string, Entity[]>(), campaign: new Map<string, Entity[]>() };
  const add = (level: "ad" | "adset" | "campaign", e: Entity) => {
    if (byId[level].has(e.id)) return;
    byId[level].set(e.id, e);
    const n = lower(e.name);
    if (n) byName[level].set(n, [...(byName[level].get(n) ?? []), e]);
  };
  for (const a of ads) {
    const campaign = a.campaign_id ? `${a.ad_account_id}:${a.campaign_id}` : null;
    const adset = a.adset_id ? `${a.ad_account_id}:${a.adset_id}` : null;
    if (a.campaign_id) add("campaign", { key: campaign!, id: a.campaign_id, name: a.campaign_name, adAccountId: a.ad_account_id, campaign, adset: null });
    if (a.adset_id) add("adset", { key: adset!, id: a.adset_id, name: a.adset_name, adAccountId: a.ad_account_id, campaign, adset });
    add("ad", { key: `${a.ad_account_id}:${a.ad_id}`, id: a.ad_id, name: a.ad_name, adAccountId: a.ad_account_id, campaign, adset });
  }
  const find = (level: "ad" | "adset" | "campaign", id: string | null, name: string | null) => {
    const hit = id ? byId[level].get(id) : undefined;
    if (hit) return hit;
    const named = byName[level].get(lower(name));
    return named?.length === 1 ? named[0] : undefined;
  };
  return (g: CrmGroup): { ad: string | null; adset: string | null; campaign: string | null } => {
    const ad = find("ad", g.ad_id, g.ad_name);
    if (ad) return { ad: ad.key, adset: ad.adset, campaign: ad.campaign };
    const adset = find("adset", g.adset_id, g.adset_name);
    if (adset) return { ad: null, adset: adset.key, campaign: adset.campaign };
    const campaign = find("campaign", g.campaign_id, g.campaign_name);
    return { ad: null, adset: null, campaign: campaign?.key ?? null };
  };
}

type Acc = { crm: MetaCrmCounts; customers: Set<string> };
const newAcc = (): Acc => ({ crm: emptyCrm(), customers: new Set() });
function addGroup(acc: Acc, g: CrmGroup) {
  if (g.kind === "lead") acc.crm.leads += g.n;
  else if (g.kind === "booked") acc.crm.booked += g.n;
  else if (g.kind === "showed") acc.crm.showed += g.n;
  else if (g.kind === "sale") {
    acc.crm.sales += g.n;
    acc.crm.revenue += g.amount;
    for (const c of g.customers ?? []) acc.customers.add(c);
    acc.crm.customers = acc.customers.size;
  } else {
    acc.crm.wonDeals += g.n;
    acc.crm.wonValue += g.amount;
  }
}

const isActive = (s: string | null) => s === "ACTIVE";
/** A campaign's or ad set's status from its ads': ACTIVE when one is, else paused when one is, else the first known. */
function rollupStatus(statuses: (string | null)[]) {
  if (statuses.some(isActive)) return "ACTIVE";
  if (statuses.some((s) => s?.includes("PAUSED"))) return "PAUSED";
  return statuses.find((s) => !!s) ?? null;
}

function sortValue(r: MetaBreakdownRow, sort: MetaBreakdownSort): number | null {
  switch (sort) {
    case "spend": return r.spend;
    case "true_roas": return r.trueRoas;
    case "revenue": return r.crm.revenue;
    case "crm_leads": return r.crm.leads;
    case "cpl": return r.cpl;
    case "cost_per_booking": return r.costPerBooking;
    case "cac": return r.cac;
    case "sales": return r.crm.sales;
    case "booked": return r.crm.booked;
    case "meta_leads": return r.metaLeads;
    case "impressions": return r.impressions;
    case "clicks": return r.clicks;
    case "ctr": return r.ctr;
    case "unique_outbound_ctr": return r.uniqueOutboundCtr;
    case "cpm": return r.cpm;
    case "hook_rate": return r.video.hookRate;
    case "p25_rate": return r.video.p25Rate;
    case "p50_rate": return r.video.p50Rate;
    case "p75_rate": return r.video.p75Rate;
    case "p100_rate": return r.video.p100Rate;
    case "thruplay_rate": return r.video.thruplayRate;
  }
}

/** Sorts rows by a metric: costs cheapest first, the rest biggest first; rows without the value last, then by spend. */
export function sortMetaRows(rows: MetaBreakdownRow[], sort: MetaBreakdownSort): MetaBreakdownRow[] {
  const asc = ASCENDING.has(sort);
  return [...rows].sort((a, b) => {
    const x = sortValue(a, sort);
    const y = sortValue(b, sort);
    if (x == null && y == null) return b.spend - a.spend || a.name.localeCompare(b.name);
    if (x == null) return 1;
    if (y == null) return -1;
    return (asc ? x - y : y - x) || b.spend - a.spend || a.name.localeCompare(b.name);
  });
}

/** Campaigns, ad sets, ads or creatives with Meta's numbers and the CRM's results from them. RLS applies. */
export async function metaBreakdown(tx: UserTx, subAccountId: string, opts: MetaBreakdownOptions): Promise<MetaBreakdown> {
  const model = opts.model ?? "first";
  const level = opts.level;
  const [ads, crm] = await Promise.all([adRows(tx, subAccountId, opts.since, opts.until, opts.adAccountIds), crmGroups(tx, subAccountId, opts.since, opts.until, model)]);

  // Where each CRM result belongs, at the level shown.
  const resolve = resolver(ads);
  const levelKey = level === "creative" ? "ad" : level;
  const crmBy = new Map<string, Acc>();
  const unmatched = newAcc();
  for (const g of crm.groups) {
    const key = resolve(g)[levelKey];
    if (!key) {
      addGroup(unmatched, g);
      continue;
    }
    if (!crmBy.has(key)) crmBy.set(key, newAcc());
    addGroup(crmBy.get(key)!, g);
  }

  // The ads under the chosen campaign / ad set, rolled up to the level.
  const scoped = ads.filter((a) => (!opts.campaignId || a.campaign_id === opts.campaignId) && (!opts.adsetId || a.adset_id === opts.adsetId));
  type Build = { row: MetaBreakdownRow; statuses: (string | null)[] };
  const built = new Map<string, Build>();
  for (const a of scoped) {
    const id = level === "campaign" ? a.campaign_id : level === "adset" ? a.adset_id : a.ad_id;
    if (!id) continue;
    const key = `${a.ad_account_id}:${id}`;
    const status = a.effective_status ?? a.status;
    let b = built.get(key);
    if (!b) {
      const name = level === "campaign" ? a.campaign_name : level === "adset" ? a.adset_name : a.ad_name;
      b = {
        statuses: [],
        row: {
          level,
          id,
          name: name || id,
          adAccountId: a.ad_account_id,
          currency: (a.currency ?? "INR").toUpperCase(),
          status: null,
          campaignId: a.campaign_id,
          campaignName: a.campaign_name,
          adsetId: level === "campaign" ? null : a.adset_id,
          adsetName: level === "campaign" ? null : a.adset_name,
          ads: 0,
          spend: 0,
          impressions: 0,
          reach: 0,
          clicks: 0,
          linkClicks: 0,
          outboundClicks: 0,
          uniqueOutboundClicks: 0,
          ctr: null,
          uniqueOutboundCtr: null,
          cpm: null,
          metaLeads: 0,
          metaPurchases: 0,
          metaPurchaseValue: 0,
          crm: crmBy.get(key)?.crm ?? emptyCrm(),
          cpl: null,
          costPerBooking: null,
          cac: null,
          trueRoas: null,
          video: { plays3s: 0, p25: 0, p50: 0, p75: 0, p100: 0, thruplay: 0, hookRate: null, p25Rate: null, p50Rate: null, p75Rate: null, p100Rate: null, thruplayRate: null },
          creative:
            level === "ad" || level === "creative"
              ? {
                  creativeId: a.creative_id,
                  thumbnailUrl: a.image_url || a.thumbnail_url,
                  imageUrl: a.image_url,
                  previewUrl: a.preview_url,
                  body: a.body,
                  title: a.title,
                  callToAction: a.call_to_action_type,
                  objectType: a.object_type,
                  isVideo: !!a.video_id || a.object_type === "VIDEO",
                }
              : null,
        },
      };
      built.set(key, b);
    }
    const r = b.row;
    b.statuses.push(status);
    r.ads += 1;
    r.spend += a.spend;
    r.impressions += a.impressions;
    r.reach += a.reach;
    r.clicks += a.clicks;
    r.linkClicks += a.link_clicks;
    r.outboundClicks += a.outbound;
    r.uniqueOutboundClicks += a.unique_outbound;
    r.metaLeads += a.meta_leads;
    r.metaPurchases += a.meta_purchases;
    r.metaPurchaseValue += a.meta_purchase_value;
    r.video.plays3s += a.v3;
    r.video.p25 += a.v25;
    r.video.p50 += a.v50;
    r.video.p75 += a.v75;
    r.video.p100 += a.v100;
    r.video.thruplay += a.thruplay;
  }

  const q = lower(opts.q);
  let rows: MetaBreakdownRow[] = [];
  for (const { row: r, statuses } of built.values()) {
    r.status = level === "ad" || level === "creative" ? (statuses[0] ?? null) : rollupStatus(statuses);
    r.ctr = pct(r.clicks, r.impressions);
    r.uniqueOutboundCtr = pct(r.uniqueOutboundClicks, r.reach);
    r.cpm = r.impressions > 0 ? (r.spend / r.impressions) * 1000 : null;
    r.cpl = per(r.spend, r.crm.leads);
    r.costPerBooking = per(r.spend, r.crm.booked);
    r.cac = per(r.spend, r.crm.customers);
    r.trueRoas = r.currency === crm.currency.toUpperCase() && r.spend > 0 ? r.crm.revenue / 100 / r.spend : null;
    const v = r.video;
    v.hookRate = pct(v.plays3s, r.impressions);
    v.p25Rate = pct(v.p25, v.plays3s);
    v.p50Rate = pct(v.p50, v.plays3s);
    v.p75Rate = pct(v.p75, v.plays3s);
    v.p100Rate = pct(v.p100, v.plays3s);
    v.thruplayRate = pct(v.thruplay, v.plays3s);
    // Only what had something in the range: spend, impressions, or a CRM result.
    const crmAny = r.crm.leads + r.crm.booked + r.crm.showed + r.crm.sales + r.crm.wonDeals > 0;
    if (r.spend <= 0 && r.impressions <= 0 && !crmAny) continue;
    if (opts.status === "active" && !isActive(r.status)) continue;
    if (q) {
      const hay = [r.name, r.id, level !== "campaign" ? r.campaignName : null, level === "ad" || level === "creative" ? r.adsetName : null, r.creative?.title, r.creative?.body].map(lower).join("\n");
      if (!hay.includes(q)) continue;
    }
    rows.push(r);
  }
  rows = sortMetaRows(rows, opts.sort ?? "spend");

  const totals = new Map<string, MetaBreakdownTotal>();
  const crmTotal = newAcc();
  for (const r of rows) {
    const t = totals.get(r.currency) ?? { currency: r.currency, spend: 0, impressions: 0, reach: 0, clicks: 0, uniqueOutboundClicks: 0, metaLeads: 0, ctr: null, uniqueOutboundCtr: null, cpm: null };
    t.spend += r.spend;
    t.impressions += r.impressions;
    t.reach += r.reach;
    t.clicks += r.clicks;
    t.uniqueOutboundClicks += r.uniqueOutboundClicks;
    t.metaLeads += r.metaLeads;
    totals.set(r.currency, t);
    for (const k of Object.keys(crmTotal.crm) as (keyof MetaCrmCounts)[]) if (k !== "customers") crmTotal.crm[k] += r.crm[k];
    crmTotal.crm.customers += r.crm.customers;
  }
  for (const t of totals.values()) {
    t.ctr = pct(t.clicks, t.impressions);
    t.uniqueOutboundCtr = pct(t.uniqueOutboundClicks, t.reach);
    t.cpm = t.impressions > 0 ? (t.spend / t.impressions) * 1000 : null;
  }

  const named = (id: string | null | undefined, pickName: (a: AdRow) => string | null, pickId: (a: AdRow) => string | null) => {
    if (!id) return null;
    const hit = ads.find((a) => pickId(a) === id && pickName(a));
    return { id, name: (hit && pickName(hit)) || id };
  };
  const limit = Math.min(Math.max(opts.limit ?? 200, 1), 1000);
  return {
    level,
    model,
    crmCurrency: crm.currency.toUpperCase(),
    rows: rows.slice(0, limit),
    count: rows.length,
    totals: [...totals.values()].sort((a, b) => b.spend - a.spend),
    crm: crmTotal.crm,
    unmatched: opts.campaignId || opts.adsetId || q || opts.status === "active" ? null : unmatched.crm,
    campaign: named(opts.campaignId, (a) => a.campaign_name, (a) => a.campaign_id),
    adset: named(opts.adsetId, (a) => a.adset_name, (a) => a.adset_id),
  };
}
