import { googleAdsDailyInsights, googleAdsInsightsSync, type UserTx } from "@asr/db";
import { and, eq, gte, inArray, lte, sql, type SQL } from "drizzle-orm";
import { decryptSecret } from "./ai";
import { GoogleAdsClient, GoogleAdsError } from "./google-ads";
import { addDaysIso, ISO_DATE, todayIso } from "./meta-ads-metrics";

/**
 * Google Ads daily insights (docs/GOOGLE_ADS.md "Daily insights"): Google's numbers per ad and day, read with GAQL
 * SearchStream and kept in google_ads_daily_insights so reports read the database instead of waiting for Google.
 *
 * - The jobs tick syncs linked accounts that are due: the last 3 days about once an hour, and once per account a
 *   backfill of older days, 14 days per step, back to GOOGLE_ADS_BACKFILL_DAYS (90 by default, 3–400).
 * - Pages refresh stale accounts right after the person's own read of their linked accounts (stale-while-revalidate).
 * - Google's rate limit stops the run and holds the account back 15 minutes; a revoked sign-in or no access, 6 hours.
 *
 * Writes go through app.google_ads_insights_* for the service role only; people read with RLS (Google Ads or Reporting).
 * Amounts in different currencies are never added together.
 */

type Run = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
type Fetch = typeof fetch;
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const VIDEO_FIELDS = [
  "metrics.video_trueview_views",
  "metrics.video_trueview_view_rate",
  "metrics.trueview_average_cpv",
  "metrics.video_quartile_p25_rate",
  "metrics.video_quartile_p50_rate",
  "metrics.video_quartile_p75_rate",
  "metrics.video_quartile_p100_rate",
];
const BASE_METRICS = [
  "metrics.cost_micros",
  "metrics.impressions",
  "metrics.clicks",
  "metrics.interactions",
  "metrics.conversions",
  "metrics.conversions_value",
  "metrics.all_conversions",
  "metrics.view_through_conversions",
];
const CAMPAIGN_FIELDS = [
  "segments.date",
  "customer.currency_code",
  "customer.time_zone",
  "campaign.id",
  "campaign.name",
  "campaign.status",
  "campaign.advertising_channel_type",
  "campaign.advertising_channel_sub_type",
];
const AD_FIELDS = ["ad_group.id", "ad_group.name", "ad_group.status", "ad_group_ad.ad.id", "ad_group_ad.ad.name", "ad_group_ad.ad.type", "ad_group_ad.status"];

/** The GAQL for ad-level rows (`ad_group_ad`) or campaign totals (`campaign`), per day, between two days (inclusive). */
export function googleAdsQuery(level: "ad" | "campaign", since: string, until: string, opts: { video?: boolean } = {}): string {
  if (!ISO_DATE.test(since) || !ISO_DATE.test(until)) throw new Error("bad dates");
  const fields = [...CAMPAIGN_FIELDS, ...(level === "ad" ? AD_FIELDS : []), ...BASE_METRICS, ...(opts.video === false ? [] : VIDEO_FIELDS)];
  return `SELECT ${fields.join(", ")} FROM ${level === "ad" ? "ad_group_ad" : "campaign"} WHERE segments.date BETWEEN '${since}' AND '${until}'`;
}

const n = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
/** Plain decimal text the database accepts (no exponent). */
const dec = (v: number, digits: number) => {
  if (!Number.isFinite(v)) return "0";
  const t = v.toFixed(digits);
  return t.includes(".") ? t.replace(/\.?0+$/, "") : t;
};
const str = (v: unknown) => (v == null || v === "" ? null : String(v));
const rateText = (v: unknown) => (v == null || !Number.isFinite(Number(v)) ? null : dec(Math.min(Math.max(Number(v), 0), 1), 8));

export type GoogleInsightRow = Record<string, string | null>;

/** One SearchStream result (camelCase JSON) as app.google_ads_insights_save takes it. */
export function googleInsightRow(r: Row): GoogleInsightRow {
  const c = (r?.campaign ?? {}) as Row;
  const g = (r?.adGroup ?? {}) as Row;
  const aa = (r?.adGroupAd ?? {}) as Row;
  const ad = (aa.ad ?? {}) as Row;
  const m = (r?.metrics ?? {}) as Row;
  const adId = str(ad.id);
  return {
    date: String(r?.segments?.date ?? ""),
    campaign_id: str(c.id),
    campaign_name: str(c.name),
    channel_type: str(c.advertisingChannelType),
    channel_sub_type: str(c.advertisingChannelSubType),
    campaign_status: str(c.status),
    ad_group_id: adId ? str(g.id) : null,
    ad_group_name: adId ? str(g.name) : null,
    ad_group_status: adId ? str(g.status) : null,
    ad_id: adId,
    ad_name: str(ad.name),
    ad_type: str(ad.type),
    ad_status: str(aa.status),
    cost: dec(n(m.costMicros) / 1_000_000, 6),
    impressions: dec(n(m.impressions), 0),
    clicks: dec(n(m.clicks), 0),
    interactions: dec(n(m.interactions), 0),
    conversions: dec(n(m.conversions), 4),
    conversions_value: dec(n(m.conversionsValue), 4),
    all_conversions: dec(n(m.allConversions), 4),
    view_through_conversions: dec(n(m.viewThroughConversions), 0),
    video_trueview_views: dec(n(m.videoTrueviewViews), 0),
    video_trueview_view_rate: rateText(m.videoTrueviewViewRate),
    // Average CPV comes in micros, like every Google Ads money metric.
    trueview_average_cpv: m.trueviewAverageCpv == null ? null : dec(n(m.trueviewAverageCpv) / 1_000_000, 6),
    video_quartile_p25_rate: rateText(m.videoQuartileP25Rate),
    video_quartile_p50_rate: rateText(m.videoQuartileP50Rate),
    video_quartile_p75_rate: rateText(m.videoQuartileP75Rate),
    video_quartile_p100_rate: rateText(m.videoQuartileP100Rate),
  };
}

/**
 * Ad rows, plus one campaign-level row for each campaign and day that reports no ads (Performance Max, Smart, …), so
 * spend adds up to the account's without counting any campaign twice.
 */
export function mergeGoogleRows(adRows: GoogleInsightRow[], campaignRows: GoogleInsightRow[]): GoogleInsightRow[] {
  const withAds = new Set(adRows.map((r) => `${r.date}|${r.campaign_id}`));
  const rest = campaignRows.filter((r) => !withAds.has(`${r.date}|${r.campaign_id}`)).map((r) => ({ ...r, ad_group_id: null, ad_id: null, ad_name: null, ad_type: null, ad_status: null }));
  return [...adRows, ...rest];
}

/**
 * One account's rows for a range: ad level and campaign level side by side. If Google refuses the YouTube video fields
 * (a version that renamed them), the rows are read again without them.
 */
export async function fetchGoogleDailyRows(client: GoogleAdsClient, customerId: string, since: string, until: string): Promise<{ rows: GoogleInsightRow[]; currency: string | null; timeZone: string | null }> {
  const read = (video: boolean) => Promise.all([client.searchStream(customerId, googleAdsQuery("ad", since, until, { video })), client.searchStream(customerId, googleAdsQuery("campaign", since, until, { video }))]);
  const [ads, campaigns] = await read(true).catch((error: unknown) => {
    if (error instanceof GoogleAdsError && error.code === "bad_request") return read(false);
    throw error;
  });
  const first = (ads[0] ?? campaigns[0]) as Row | undefined;
  return {
    rows: mergeGoogleRows(ads.map(googleInsightRow), campaigns.map(googleInsightRow)),
    currency: str(first?.customer?.currencyCode),
    timeZone: str(first?.customer?.timeZone),
  };
}

type Due = {
  account_id: string;
  agency_id: string;
  sub_account_id: string;
  customer_id: string;
  currency: string | null;
  source: string;
  login_customer_id: string | null;
  encrypted_refresh_token: string | null;
  synced_at: Date | string | null;
  backfilled_from: string | null;
  backfill_done: boolean;
};

export type GoogleAdsSyncResult = { accounts: number; rows: number; failed: number; rateLimited: boolean };

export const googleAdsBackfillDays = (env = process.env) => Math.min(Math.max(Math.round(Number(env.GOOGLE_ADS_BACKFILL_DAYS) || 90), 3), 400);
const RECENT_DAYS = 3;
const BACKFILL_STEP_DAYS = 14;
const asDate = (v: Date | string | null) => (v ? String(v instanceof Date ? v.toISOString() : v).slice(0, 10) : null);
const inFlight = new Set<string>();

/**
 * Syncs linked accounts that are due (or just `accountIds`, ones a person's own read returned): the recent days when
 * older than `minAgeMinutes`, then one backfill step. `run` is the service role (withService).
 */
export async function runGoogleAdsInsightsSync(
  run: Run,
  opts: { accountIds?: string[]; limit?: number; minAgeMinutes?: number; deadline?: number; fetch?: Fetch; env?: Record<string, string | undefined>; now?: Date; backfillDays?: number } = {},
): Promise<GoogleAdsSyncResult> {
  const out: GoogleAdsSyncResult = { accounts: 0, rows: 0, failed: 0, rateLimited: false };
  if (opts.accountIds && !opts.accountIds.length) return out;
  const minAge = opts.minAgeMinutes ?? 55;
  const ids = opts.accountIds ? sql`array[${sql.join(opts.accountIds.map((id) => sql`${id}::uuid`), sql`, `)}]` : sql`null::uuid[]`;
  const due = await run((tx) => tx.execute<Due>(sql`select * from app.google_ads_insights_due(${opts.limit ?? 5}, ${ids}, ${minAge})`));
  const today = todayIso(opts.now ?? new Date());
  const floor = addDaysIso(today, -((opts.backfillDays ?? googleAdsBackfillDays()) - 1));
  const fail = (t: Due, message: string, minutes: number) => run((tx) => tx.execute(sql`select app.google_ads_insights_fail(${t.account_id}::uuid, ${message}, ${minutes})`));
  const save = (t: Due, since: string, until: string, r: { rows: GoogleInsightRow[]; currency: string | null; timeZone: string | null }, recent: boolean, from: string | null, done: boolean) =>
    run((tx) =>
      tx.execute<{ n: number }>(
        sql`select app.google_ads_insights_save(${t.account_id}::uuid, ${since}::date, ${until}::date, ${JSON.stringify(r.rows)}::jsonb, ${recent}, ${from}::date, ${done}, ${r.currency}, ${r.timeZone}) as n`,
      ),
    ).then((x) => Number(x[0]?.n ?? 0));

  for (const t of due) {
    if (out.rateLimited || (opts.deadline && Date.now() > opts.deadline)) break;
    if (inFlight.has(t.account_id)) continue;
    inFlight.add(t.account_id);
    try {
      if (!t.encrypted_refresh_token) {
        await fail(t, t.source === "client" ? "The client's own Google Ads connection is missing." : "The agency hasn't connected Google Ads yet.", 360);
        out.failed += 1;
        continue;
      }
      const client = new GoogleAdsClient(decryptSecret(t.encrypted_refresh_token), { fetch: opts.fetch, env: opts.env, loginCustomerId: t.login_customer_id });
      const syncedAt = t.synced_at ? new Date(t.synced_at) : null;
      let from = asDate(t.backfilled_from);
      if (!syncedAt || Date.now() - syncedAt.getTime() >= minAge * 60_000) {
        const since = addDaysIso(today, -(RECENT_DAYS - 1));
        const r = await fetchGoogleDailyRows(client, t.customer_id, since, today);
        from = from && from < since ? from : since;
        out.rows += await save(t, since, today, r, true, from, from <= floor);
      }
      if (!t.backfill_done && from && from > floor && !(opts.deadline && Date.now() > opts.deadline)) {
        const end = addDaysIso(from, -1);
        const start = addDaysIso(end, -(BACKFILL_STEP_DAYS - 1)) < floor ? floor : addDaysIso(end, -(BACKFILL_STEP_DAYS - 1));
        const r = await fetchGoogleDailyRows(client, t.customer_id, start, end);
        out.rows += await save(t, start, end, r, false, start, start <= floor);
      }
      out.accounts += 1;
    } catch (error) {
      out.failed += 1;
      if (error instanceof GoogleAdsError) {
        if (error.code === "rate_limited") out.rateLimited = true;
        const minutes = error.code === "rate_limited" ? 15 : error.code === "token" || error.code === "no_access" || error.code === "not_configured" ? 360 : 60;
        await fail(t, error.message, minutes).catch(() => undefined);
      } else {
        console.error("google ads insights sync failed", error instanceof Error ? error.message.slice(0, 200) : "error");
        await fail(t, "Couldn't save Google's numbers. It will be tried again.", 30).catch(() => undefined);
      }
    } finally {
      inFlight.delete(t.account_id);
    }
  }
  return out;
}

// ── Reading (as the person: RLS, Google Ads or Reporting) ─────────────────────────────────────────────────────────

/** Campaign types the dashboard filters by ("video" is YouTube: Video campaigns and any campaign with TrueView views). */
export const GOOGLE_ADS_CHANNELS = [
  { id: "all", label: "All campaigns" },
  { id: "search", label: "Search" },
  { id: "video", label: "YouTube / Video" },
  { id: "pmax", label: "Performance Max" },
  { id: "display", label: "Display" },
  { id: "demand_gen", label: "Demand Gen" },
  { id: "shopping", label: "Shopping" },
  { id: "other", label: "Other" },
] as const;
export type GoogleAdsChannel = (typeof GOOGLE_ADS_CHANNELS)[number]["id"];
export const googleAdsChannel = (v?: string | null): GoogleAdsChannel => (GOOGLE_ADS_CHANNELS.find((c) => c.id === v)?.id ?? "all") as GoogleAdsChannel;

const CHANNEL_TYPES: Record<Exclude<GoogleAdsChannel, "all" | "video" | "other">, string[]> = {
  search: ["SEARCH"],
  pmax: ["PERFORMANCE_MAX"],
  display: ["DISPLAY"],
  demand_gen: ["DEMAND_GEN", "DISCOVERY"],
  shopping: ["SHOPPING"],
};
const KNOWN = ["SEARCH", "PERFORMANCE_MAX", "DISPLAY", "DEMAND_GEN", "DISCOVERY", "SHOPPING", "VIDEO"];
/** A friendly name for Google's advertising_channel_type. */
export function channelLabel(type: string | null | undefined): string {
  const map: Record<string, string> = {
    SEARCH: "Search",
    DISPLAY: "Display",
    SHOPPING: "Shopping",
    VIDEO: "YouTube / Video",
    PERFORMANCE_MAX: "Performance Max",
    DEMAND_GEN: "Demand Gen",
    DISCOVERY: "Demand Gen",
    MULTI_CHANNEL: "App",
    SMART: "Smart",
    LOCAL: "Local",
    LOCAL_SERVICES: "Local Services",
    HOTEL: "Hotel",
    TRAVEL: "Travel",
  };
  return type ? (map[type] ?? type.charAt(0) + type.slice(1).toLowerCase().replace(/_/g, " ")) : "—";
}

type Scope = { subAccountId: string; range: { since: string; until: string }; customerIds?: string[]; channel?: GoogleAdsChannel };

/** The WHERE for a scope (client account, dates, accounts, campaign type) on google_ads_daily_insights `d`. */
function scopeWhere(s: Scope): SQL {
  const d = googleAdsDailyInsights;
  const parts: SQL[] = [eq(d.subAccountId, s.subAccountId)];
  const dated = ISO_DATE.test(s.range.since) && ISO_DATE.test(s.range.until);
  if (dated) parts.push(gte(d.date, s.range.since), lte(d.date, s.range.until));
  if (s.customerIds) parts.push(s.customerIds.length ? inArray(d.customerId, s.customerIds) : sql`false`);
  const ch = s.channel ?? "all";
  if (ch === "video") {
    // YouTube: Video campaigns, and any campaign that got TrueView views in the same dates (Demand Gen, PMax video ads).
    const dates = dated ? sql` and v.date between ${s.range.since}::date and ${s.range.until}::date` : sql``;
    parts.push(sql`(${d.channelType} = 'VIDEO' or ${d.campaignId} in (select v.campaign_id from public.google_ads_daily_insights v where v.sub_account_id = ${s.subAccountId}::uuid and v.video_trueview_views > 0${dates}))`);
  } else if (ch === "other") {
    parts.push(sql`coalesce(${d.channelType}, '') not in (${sql.join(KNOWN.map((k) => sql`${k}`), sql`, `)})`);
  } else if (ch !== "all") {
    parts.push(inArray(d.channelType, CHANNEL_TYPES[ch]));
  }
  return and(...parts)!;
}

/** The sums every Google Ads metric is worked out from (so groups and rows can be added up exactly). */
export type GoogleAdsSums = {
  cost: number;
  impressions: number;
  clicks: number;
  interactions: number;
  conversions: number;
  conversionsValue: number;
  allConversions: number;
  viewThroughConversions: number;
  views: number;
  /** Spend on rows that got TrueView views (CPV = this ÷ views). */
  viewCost: number;
  /** Σ view rate × impressions, and the impressions of rows with a view rate. */
  viewRateWeighted: number;
  viewRateImpressions: number;
  /** Σ quartile rate × impressions, and the impressions of rows with quartile rates. */
  p25Weighted: number;
  p50Weighted: number;
  p75Weighted: number;
  p100Weighted: number;
  quartileImpressions: number;
};

export type GoogleAdsMetrics = GoogleAdsSums & {
  ctr: number | null;
  cpc: number | null;
  cpm: number | null;
  conversionRate: number | null;
  costPerConversion: number | null;
  roas: number | null;
  viewRate: number | null;
  cpv: number | null;
  p25: number | null;
  p50: number | null;
  p75: number | null;
  p100: number | null;
};

const div = (a: number, b: number) => (b > 0 && Number.isFinite(a) ? a / b : null);

/** Rates and costs from sums (percentages as 0–100; costs in the account currency). */
export function googleAdsMetrics(s: GoogleAdsSums): GoogleAdsMetrics {
  const pct = (a: number, b: number) => (b > 0 ? (a / b) * 100 : null);
  return {
    ...s,
    ctr: pct(s.clicks, s.impressions),
    cpc: div(s.cost, s.clicks),
    cpm: s.impressions > 0 ? (s.cost / s.impressions) * 1000 : null,
    conversionRate: pct(s.conversions, s.interactions || s.clicks),
    costPerConversion: s.conversions > 0 ? s.cost / s.conversions : null,
    roas: s.cost > 0 && s.conversionsValue > 0 ? s.conversionsValue / s.cost : null,
    viewRate: pct(s.viewRateWeighted, s.viewRateImpressions),
    cpv: div(s.viewCost, s.views),
    p25: pct(s.p25Weighted, s.quartileImpressions),
    p50: pct(s.p50Weighted, s.quartileImpressions),
    p75: pct(s.p75Weighted, s.quartileImpressions),
    p100: pct(s.p100Weighted, s.quartileImpressions),
  };
}

export const EMPTY_GOOGLE_SUMS: GoogleAdsSums = {
  cost: 0,
  impressions: 0,
  clicks: 0,
  interactions: 0,
  conversions: 0,
  conversionsValue: 0,
  allConversions: 0,
  viewThroughConversions: 0,
  views: 0,
  viewCost: 0,
  viewRateWeighted: 0,
  viewRateImpressions: 0,
  p25Weighted: 0,
  p50Weighted: 0,
  p75Weighted: 0,
  p100Weighted: 0,
  quartileImpressions: 0,
};

/** Adds sums (only ever of the same currency). */
export function addGoogleSums(a: GoogleAdsSums, b: GoogleAdsSums): GoogleAdsSums {
  const out = { ...a };
  for (const k of Object.keys(out) as (keyof GoogleAdsSums)[]) out[k] = a[k] + b[k];
  return out;
}

const d = googleAdsDailyInsights;
const sumColumns = {
  cost: sql<string>`coalesce(sum(${d.cost}), 0)`,
  impressions: sql<string>`coalesce(sum(${d.impressions}), 0)`,
  clicks: sql<string>`coalesce(sum(${d.clicks}), 0)`,
  interactions: sql<string>`coalesce(sum(${d.interactions}), 0)`,
  conversions: sql<string>`coalesce(sum(${d.conversions}), 0)`,
  conversionsValue: sql<string>`coalesce(sum(${d.conversionsValue}), 0)`,
  allConversions: sql<string>`coalesce(sum(${d.allConversions}), 0)`,
  viewThroughConversions: sql<string>`coalesce(sum(${d.viewThroughConversions}), 0)`,
  views: sql<string>`coalesce(sum(${d.videoTrueviewViews}), 0)`,
  viewCost: sql<string>`coalesce(sum(${d.cost}) filter (where ${d.videoTrueviewViews} > 0), 0)`,
  viewRateWeighted: sql<string>`coalesce(sum(${d.videoTrueviewViewRate} * ${d.impressions}), 0)`,
  viewRateImpressions: sql<string>`coalesce(sum(${d.impressions}) filter (where ${d.videoTrueviewViewRate} is not null), 0)`,
  p25Weighted: sql<string>`coalesce(sum(${d.videoQuartileP25Rate} * ${d.impressions}), 0)`,
  p50Weighted: sql<string>`coalesce(sum(${d.videoQuartileP50Rate} * ${d.impressions}), 0)`,
  p75Weighted: sql<string>`coalesce(sum(${d.videoQuartileP75Rate} * ${d.impressions}), 0)`,
  p100Weighted: sql<string>`coalesce(sum(${d.videoQuartileP100Rate} * ${d.impressions}), 0)`,
  quartileImpressions: sql<string>`coalesce(sum(${d.impressions}) filter (where ${d.videoQuartileP25Rate} is not null), 0)`,
};
const toSums = (r: Record<keyof GoogleAdsSums, string | number>): GoogleAdsSums => {
  const out = { ...EMPTY_GOOGLE_SUMS };
  for (const k of Object.keys(out) as (keyof GoogleAdsSums)[]) out[k] = n(r[k]);
  return out;
};

export type GoogleAdsSpendGroup = GoogleAdsMetrics & {
  currency: string;
  /** YouTube / Video spend and its views, inside the group's totals. */
  videoCost: number;
  videoViews: number;
};

export type GoogleAdsTotals = {
  /** One group per currency (never added together), biggest spend first. */
  groups: GoogleAdsSpendGroup[];
  syncedAt: Date | null;
  synced: number;
  errors: { customerId: string; error: string }[];
};

/** Google's stored numbers for a client account over a range (lifetime when empty), per currency. RLS applies. */
export async function googleAdsTotals(tx: UserTx, subAccountId: string, range: { since: string; until: string }, opts: { customerIds?: string[]; channel?: GoogleAdsChannel } = {}): Promise<GoogleAdsTotals> {
  const scope: Scope = { subAccountId, range, customerIds: opts.customerIds, channel: opts.channel };
  const video = sql`(${d.channelType} = 'VIDEO' or ${d.videoTrueviewViews} > 0)`;
  const stateWhere: SQL[] = [eq(googleAdsInsightsSync.subAccountId, subAccountId)];
  if (opts.customerIds) stateWhere.push(opts.customerIds.length ? inArray(googleAdsInsightsSync.customerId, opts.customerIds) : sql`false`);
  const [groups, states] = await Promise.all([
    tx
      .select({
        currency: sql<string>`coalesce(${d.currency}, 'INR')`,
        ...sumColumns,
        videoCost: sql<string>`coalesce(sum(${d.cost}) filter (where ${video}), 0)`,
        videoViews: sql<string>`coalesce(sum(${d.videoTrueviewViews}) filter (where ${video}), 0)`,
      })
      .from(d)
      .where(scopeWhere(scope))
      .groupBy(sql`1`)
      .orderBy(sql`2 desc`),
    tx.select({ customerId: googleAdsInsightsSync.customerId, syncedAt: googleAdsInsightsSync.syncedAt, error: googleAdsInsightsSync.error }).from(googleAdsInsightsSync).where(and(...stateWhere)),
  ]);
  const times = states.map((s) => s.syncedAt).filter((x): x is Date => !!x);
  return {
    groups: groups.map((g) => ({ currency: g.currency, ...googleAdsMetrics(toSums(g)), videoCost: n(g.videoCost), videoViews: n(g.videoViews) })),
    syncedAt: times.length === states.length && times.length ? new Date(Math.min(...times.map((x) => x.getTime()))) : null,
    synced: times.length,
    errors: states.filter((s) => s.error).map((s) => ({ customerId: s.customerId, error: s.error! })),
  };
}

export type GoogleAdsLevel = "campaign" | "ad_group" | "ad";
export const googleAdsLevel = (v?: string | null): GoogleAdsLevel => (v === "ad_group" || v === "ad" ? v : "campaign");

export type GoogleAdsBreakdownRow = {
  /** Unique within the table: customer, campaign, ad group and ad ids as far as the level goes. */
  key: string;
  customerId: string;
  currency: string;
  campaignId: string;
  campaignName: string | null;
  channelType: string | null;
  adGroupId: string;
  adGroupName: string | null;
  adId: string;
  adName: string | null;
  adType: string | null;
  /** The latest status Google reported in the range (ENABLED, PAUSED, REMOVED). */
  status: string | null;
  metrics: GoogleAdsMetrics;
};

/**
 * The drill-down table (docs/GOOGLE_ADS.md "Drill-down"): campaigns, a campaign's ad groups, or an ad group's ads, over
 * the range, with the campaign type filter. Campaigns that report no ads (Performance Max) show as one row with an
 * empty ad group / ad. Biggest spend first; at most 500 rows. RLS applies.
 */
export async function googleAdsBreakdown(
  tx: UserTx,
  subAccountId: string,
  range: { since: string; until: string },
  opts: { level?: GoogleAdsLevel; campaignId?: string | null; adGroupId?: string | null; customerIds?: string[]; channel?: GoogleAdsChannel } = {},
): Promise<GoogleAdsBreakdownRow[]> {
  const level = opts.level ?? "campaign";
  const where: SQL[] = [scopeWhere({ subAccountId, range, customerIds: opts.customerIds, channel: opts.channel })];
  if (opts.campaignId && /^[0-9]{1,30}$/.test(opts.campaignId)) where.push(eq(d.campaignId, opts.campaignId));
  if (opts.adGroupId != null && /^([0-9]{1,30})?$/.test(opts.adGroupId) && level === "ad") where.push(eq(d.adGroupId, opts.adGroupId));
  const latest = (col: SQL | typeof d.campaignName) => sql<string | null>`(array_agg(${col} order by ${d.date} desc) filter (where ${col} is not null))[1]`;
  const groupCols = level === "campaign" ? [d.customerId, d.campaignId, sql`coalesce(${d.currency}, 'INR')`] : level === "ad_group" ? [d.customerId, d.campaignId, d.adGroupId, sql`coalesce(${d.currency}, 'INR')`] : [d.customerId, d.campaignId, d.adGroupId, d.adId, sql`coalesce(${d.currency}, 'INR')`];
  const rows = await tx
    .select({
      customerId: d.customerId,
      currency: sql<string>`coalesce(${d.currency}, 'INR')`,
      campaignId: d.campaignId,
      adGroupId: level === "campaign" ? sql<string>`''` : d.adGroupId,
      adId: level === "ad" ? d.adId : sql<string>`''`,
      campaignName: latest(d.campaignName),
      channelType: latest(sql`${d.channelType}`),
      adGroupName: level === "campaign" ? sql<string | null>`null` : latest(sql`${d.adGroupName}`),
      adName: level === "ad" ? latest(sql`${d.adName}`) : sql<string | null>`null`,
      adType: level === "ad" ? latest(sql`${d.adType}`) : sql<string | null>`null`,
      status: latest(level === "campaign" ? sql`${d.campaignStatus}` : level === "ad_group" ? sql`${d.adGroupStatus}` : sql`${d.adStatus}`),
      ...sumColumns,
    })
    .from(d)
    .where(and(...where))
    .groupBy(...groupCols)
    .orderBy(sql`sum(${d.cost}) desc`, sql`sum(${d.impressions}) desc`)
    .limit(500);
  return rows.map((r) => ({
    key: [r.customerId, r.campaignId, r.adGroupId, r.adId].join(":"),
    customerId: r.customerId,
    currency: r.currency,
    campaignId: r.campaignId,
    campaignName: r.campaignName,
    channelType: r.channelType,
    adGroupId: r.adGroupId,
    adGroupName: r.adGroupName,
    adId: r.adId,
    adName: r.adName,
    adType: r.adType,
    status: r.status,
    metrics: googleAdsMetrics(toSums(r)),
  }));
}

/** Spend, conversions and views per day and currency (the dashboard's chart). RLS applies. */
export async function googleAdsDaily(tx: UserTx, subAccountId: string, range: { since: string; until: string }, opts: { customerIds?: string[]; channel?: GoogleAdsChannel } = {}) {
  const rows = await tx
    .select({
      date: d.date,
      currency: sql<string>`coalesce(${d.currency}, 'INR')`,
      cost: sql<string>`coalesce(sum(${d.cost}), 0)`,
      conversions: sql<string>`coalesce(sum(${d.conversions}), 0)`,
      views: sql<string>`coalesce(sum(${d.videoTrueviewViews}), 0)`,
    })
    .from(d)
    .where(scopeWhere({ subAccountId, range, customerIds: opts.customerIds, channel: opts.channel }))
    .groupBy(d.date, sql`2`)
    .orderBy(d.date);
  return rows.map((r) => ({ date: String(r.date), currency: r.currency, cost: n(r.cost), conversions: n(r.conversions), views: n(r.views) }));
}

/** A readable name for a Google ad (most ads, e.g. responsive search ads, have none of their own). */
export function googleAdLabel(r: Pick<GoogleAdsBreakdownRow, "adId" | "adName" | "adType">): string {
  if (!r.adId) return "Whole campaign (no ads reported)";
  if (r.adName) return r.adName;
  const type = r.adType ? r.adType.toLowerCase().replace(/_/g, " ") : "ad";
  return `${type.charAt(0).toUpperCase()}${type.slice(1)} #${r.adId}`;
}
