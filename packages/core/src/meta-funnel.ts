import type { UserTx } from "@asr/db";
import { sql, type SQL } from "drizzle-orm";
import { metaTouch, touchValue, type AttributionModel } from "./attribution";
import { metaAdRows, metaCrmResolver, type MetaAdRow } from "./meta-breakdown";
import { dealsWithReach } from "./meta-deal-reach";
import { appResultsRange } from "./meta-ads-agency";

/**
 * The full-funnel waterfall (docs/META_ADS.md "Funnel"): from Meta's impressions and link clicks to the people who
 * became CRM leads from those ads in the range (by first or last touch), then of those people how many booked, showed,
 * got a deal, reached each stage of a pipeline, won and paid, whenever that happened. Each step shows its rate from the
 * step before and the drop-off (people and, for deals, value). Narrowed by ad account, campaign, ad set or ad (the
 * lead's tracking matched to Meta's ids, else a unique name, as in the drill-down). Read as the person (RLS): a CRM
 * module they can't see counts as zero. CRM money in the orders' main currency, minor units.
 */

export type MetaFunnelStep = {
  key: string;
  label: string;
  kind: "meta" | "crm" | "stage";
  count: number;
  /** Value of the step (deals, stages, won: deal values; paid: revenue), CRM currency minor units. */
  value: number | null;
  /** This step ÷ the step before, as a percentage. */
  rate: number | null;
  /** The step before minus this one (never below 0), and the value lost between them. */
  dropOff: number | null;
  dropValue: number | null;
};

export type MetaFunnelOption = { id: string; name: string; parent: string | null };

export type MetaFunnel = {
  model: AttributionModel;
  crmCurrency: string;
  /** Meta's spend per currency over the ads shown. */
  spend: { currency: string; amount: number }[];
  steps: MetaFunnelStep[];
  pipelines: { id: string; name: string }[];
  /** The pipeline whose stages are shown; null: all pipelines (no stages). */
  pipelineId: string | null;
  /** What leaked: no-shows, deals lost or still open (of these leads), carts Meta saw abandoned. */
  leakage: { noShows: number; lostDeals: number; lostValue: number; openDeals: number; openValue: number; addToCart: number; purchases: number; abandonedCarts: number };
  /** For the filters: campaigns, ad sets (parent: campaign) and ads (parent: ad set) with numbers stored. */
  options: { campaigns: MetaFunnelOption[]; adsets: MetaFunnelOption[]; ads: MetaFunnelOption[] };
  filter: { campaign: MetaFunnelOption | null; adset: MetaFunnelOption | null; ad: MetaFunnelOption | null };
  /** Leads the funnel starts from were capped (very large accounts). */
  capped: boolean;
};

export type MetaFunnelOptions = {
  since: string;
  until: string;
  model?: AttributionModel;
  /** The ad accounts shown (act_…). */
  adAccountIds?: string[];
  /** Only leads matched to these ad accounts' ads (a single account picked); else every lead from Meta ads counts. */
  matchedOnly?: boolean;
  campaignId?: string | null;
  adsetId?: string | null;
  adId?: string | null;
  /** A pipeline's id, "all", or null (the one most of these leads' deals are in). */
  pipelineId?: string | null;
};

const COHORT_LIMIT = 20000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);

type Lead = {
  id: string;
  campaign_id: string | null;
  campaign_name: string | null;
  adset_id: string | null;
  adset_name: string | null;
  ad_id: string | null;
  ad_name: string | null;
  booked: boolean;
  showed: boolean;
  no_show: boolean;
  orders: number;
  revenue: number;
};
type Deal = { id: string; contact_id: string; pipeline_id: string; status: string; val: number; far: number };
type Stage = { id: string; pipeline_id: string; pipeline: string; name: string; position: number };

export async function metaFunnel(tx: UserTx, subAccountId: string, opts: MetaFunnelOptions): Promise<MetaFunnel> {
  const model = opts.model ?? "first";
  const { from, to } = appResultsRange(opts.since, opts.until);
  const within = (col: SQL) => (from && to ? sql`(${col} >= ${from.toISOString()}::timestamptz and ${col} < ${to.toISOString()}::timestamptz)` : sql`(${col} is not null)`);
  const v = (key: string) => touchValue(sql`lc.t`, key, model);
  const cur = sql`coalesce((select o.currency from orders o where o.sub_account_id = ${subAccountId} and o.status in ('paid', 'refunded') and ${within(sql`o.paid_at`)}
    group by o.currency order by sum(o.amount) desc, (o.currency = 'INR') desc limit 1), 'INR')`;

  const [ads, leadRows, stageRows] = await Promise.all([
    metaAdRows(tx, subAccountId, opts.since, opts.until, opts.adAccountIds),
    tx.execute<Lead & { currency: string }>(sql`
      with cur as (select ${cur} as currency),
      lc as materialized (
        select c.id, c.custom_fields as t from contacts c
        where c.sub_account_id = ${subAccountId} and ${within(sql`c.created_at`)} and c.custom_fields is not null and ${metaTouch(sql`c.custom_fields`, model)}
        order by c.created_at limit ${COHORT_LIMIT + 1})
      select lc.id::text as id, (select currency from cur) as currency,
        coalesce(${v("utm_campaign_id")}, ${v("utm_id")}) as campaign_id, ${v("utm_campaign")} as campaign_name,
        ${v("utm_adset_id")} as adset_id, coalesce(${v("utm_adset")}, ${v("utm_term")}) as adset_name,
        ${v("utm_ad_id")} as ad_id, coalesce(${v("utm_ad")}, ${v("utm_content")}) as ad_name,
        exists (select 1 from appointments a where a.sub_account_id = ${subAccountId} and a.contact_id = lc.id and a.status <> 'pending_payment') as booked,
        exists (select 1 from appointments a where a.sub_account_id = ${subAccountId} and a.contact_id = lc.id and a.status = 'completed') as showed,
        exists (select 1 from appointments a where a.sub_account_id = ${subAccountId} and a.contact_id = lc.id and a.status = 'no_show') as no_show,
        (select count(*) from orders o where o.sub_account_id = ${subAccountId} and o.contact_id = lc.id and o.status in ('paid', 'refunded') and o.currency = (select currency from cur))::int as orders,
        (select coalesce(sum(o.amount), 0) from orders o where o.sub_account_id = ${subAccountId} and o.contact_id = lc.id and o.status in ('paid', 'refunded') and o.currency = (select currency from cur))::float8 as revenue
      from lc`),
    tx.execute<Stage>(sql`
      select st.id::text as id, pl.id::text as pipeline_id, pl.name as pipeline, st.name, st.position
      from pipelines pl join pipeline_stages st on st.pipeline_id = pl.id
      where pl.sub_account_id = ${subAccountId}
      order by pl.created_at, pl.id, st.position, st.created_at
      limit 500`),
  ]);
  const crmCurrency = (leadRows[0]?.currency ?? (await tx.execute<{ c: string }>(sql`select ${cur} as c`))[0]?.c ?? "INR").toUpperCase();
  const capped = leadRows.length > COHORT_LIMIT;

  // Which leads count: matched to the ads shown and the campaign / ad set / ad picked.
  const resolve = metaCrmResolver(ads);
  const idOf = (key: string | null) => (key ? key.slice(key.indexOf(":") + 1) : null);
  const filtering = !!(opts.campaignId || opts.adsetId || opts.adId);
  const leads = leadRows.slice(0, COHORT_LIMIT).filter((l) => {
    const r = resolve(l);
    if (!filtering) return !opts.matchedOnly || !!r.campaign;
    if (opts.adId && idOf(r.ad) !== opts.adId) return false;
    if (opts.adsetId && idOf(r.adset) !== opts.adsetId) return false;
    if (opts.campaignId && idOf(r.campaign) !== opts.campaignId) return false;
    return true;
  });

  // Their deals (whenever they were added), with how far each got.
  const ids = leads.map((l) => l.id);
  const deals: Deal[] = ids.length
    ? (
        await tx.execute<Deal>(sql`
          select d.id::text as id, d.contact_id::text as contact_id, d.pipeline_id::text as pipeline_id, d.status, d.val::float8 as val, d.far
          from (${dealsWithReach(subAccountId, () => sql`true`, sql`${crmCurrency}`, sql`op.contact_id = any(${`{${ids.join(",")}}`}::uuid[])`)}) d
          limit 50000`)
      ).map((d) => ({ ...d, val: num(d.val), far: num(d.far) }))
    : [];

  const pipelines = [...new Map(stageRows.map((s) => [s.pipeline_id, { id: s.pipeline_id, name: s.pipeline }])).values()];
  let pipelineId: string | null = null;
  if (opts.pipelineId && opts.pipelineId !== "all" && UUID.test(opts.pipelineId) && pipelines.some((p) => p.id === opts.pipelineId)) pipelineId = opts.pipelineId;
  else if (opts.pipelineId !== "all") {
    // The pipeline most of these leads' deals are in (the only one when there's one).
    const counts = new Map<string, number>();
    for (const d of deals) counts.set(d.pipeline_id, (counts.get(d.pipeline_id) ?? 0) + 1);
    pipelineId = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? (pipelines.length === 1 ? pipelines[0]!.id : null);
  }
  const inPipeline = pipelineId ? deals.filter((d) => d.pipeline_id === pipelineId) : deals;

  // Meta's numbers for the ads picked.
  const shownAds = ads.filter((a: MetaAdRow) => (!opts.campaignId || a.campaign_id === opts.campaignId) && (!opts.adsetId || a.adset_id === opts.adsetId) && (!opts.adId || a.ad_id === opts.adId));
  const spendBy = new Map<string, number>();
  let impressions = 0;
  let linkClicks = 0;
  let addToCart = 0;
  let purchases = 0;
  for (const a of shownAds) {
    const c = (a.currency ?? "INR").toUpperCase();
    spendBy.set(c, (spendBy.get(c) ?? 0) + a.spend);
    impressions += a.impressions;
    linkClicks += a.link_clicks;
    addToCart += a.add_to_cart;
    purchases += a.meta_purchases;
  }

  // The steps: people at each one (deals: each person once, values added per deal).
  const people = (pred: (l: Lead) => boolean) => leads.filter(pred).length;
  const dealPeople = (list: Deal[]) => new Set(list.map((d) => d.contact_id)).size;
  const dealValue = (list: Deal[]) => list.reduce((s, d) => s + d.val, 0);
  type Raw = Omit<MetaFunnelStep, "rate" | "dropOff" | "dropValue">;
  const raw: Raw[] = [
    { key: "impressions", label: "Impressions", kind: "meta", count: impressions, value: null },
    { key: "link_clicks", label: "Link clicks", kind: "meta", count: linkClicks, value: null },
    { key: "leads", label: "CRM leads", kind: "crm", count: leads.length, value: null },
    { key: "booked", label: "Booked", kind: "crm", count: people((l) => l.booked), value: null },
    { key: "showed", label: "Showed", kind: "crm", count: people((l) => l.showed), value: null },
    { key: "deals", label: pipelineId ? "Got a deal" : "Got a deal (any pipeline)", kind: "crm", count: dealPeople(inPipeline), value: dealValue(inPipeline) },
  ];
  if (pipelineId) {
    for (const st of stageRows.filter((s) => s.pipeline_id === pipelineId)) {
      const reached = inPipeline.filter((d) => d.status === "won" || d.far >= Number(st.position));
      raw.push({ key: `stage:${st.id}`, label: st.name, kind: "stage", count: dealPeople(reached), value: dealValue(reached) });
    }
  }
  const won = inPipeline.filter((d) => d.status === "won");
  raw.push({ key: "won", label: "Won", kind: "crm", count: dealPeople(won), value: dealValue(won) });
  raw.push({ key: "paid", label: "Paid", kind: "crm", count: people((l) => l.orders > 0), value: leads.reduce((s, l) => s + num(l.revenue), 0) });

  const steps: MetaFunnelStep[] = raw.map((s, i) => {
    const prev = raw[i - 1];
    if (!prev) return { ...s, rate: null, dropOff: null, dropValue: null };
    return {
      ...s,
      rate: prev.count > 0 ? (s.count / prev.count) * 100 : null,
      dropOff: Math.max(prev.count - s.count, 0),
      dropValue: prev.value != null && s.value != null && (s.kind === "stage" || s.key === "won") ? Math.max(prev.value - s.value, 0) : null,
    };
  });

  const lost = inPipeline.filter((d) => d.status === "lost" || d.status === "abandoned");
  const open = inPipeline.filter((d) => d.status === "open");

  const opt = (list: MetaFunnelOption[]) => [...new Map(list.map((o) => [o.id, o])).values()].sort((a, b) => a.name.localeCompare(b.name));
  const campaigns = opt(ads.flatMap((a) => (a.campaign_id ? [{ id: a.campaign_id, name: a.campaign_name || a.campaign_id, parent: null }] : [])));
  const adsets = opt(ads.flatMap((a) => (a.adset_id ? [{ id: a.adset_id, name: a.adset_name || a.adset_id, parent: a.campaign_id }] : [])));
  const adList = opt(ads.map((a) => ({ id: a.ad_id, name: a.ad_name || a.ad_id, parent: a.adset_id })));
  const pick = (list: MetaFunnelOption[], id: string | null | undefined) => (id ? (list.find((o) => o.id === id) ?? { id, name: id, parent: null }) : null);

  return {
    model,
    crmCurrency,
    spend: [...spendBy.entries()].map(([currency, amount]) => ({ currency, amount })).sort((a, b) => b.amount - a.amount),
    steps,
    pipelines,
    pipelineId,
    leakage: {
      noShows: people((l) => l.no_show && !l.showed),
      lostDeals: lost.length,
      lostValue: dealValue(lost),
      openDeals: open.length,
      openValue: dealValue(open),
      addToCart,
      purchases,
      abandonedCarts: Math.max(addToCart - purchases, 0),
    },
    options: { campaigns, adsets, ads: adList },
    filter: { campaign: pick(campaigns, opts.campaignId), adset: pick(adsets, opts.adsetId), ad: pick(adList, opts.adId) },
    capped,
  };
}
