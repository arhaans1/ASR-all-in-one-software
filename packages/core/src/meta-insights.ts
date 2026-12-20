import { metaDailyInsights, metaInsightsSync, type UserTx } from "@asr/db";
import { and, desc, eq, gte, inArray, lte, sql, type SQL } from "drizzle-orm";
import { decryptSecret } from "./ai";
import { AdsError, MetaClient, mergeActionLists, metaAppSecretFor } from "./meta-ads";
import { addDaysIso, ISO_DATE, todayIso } from "./meta-ads-metrics";

/**
 * Meta daily insights (docs/META_ADS.md "Daily insights"): Meta's numbers per ad and day, kept in
 * meta_daily_insights so reports read the database instead of waiting for Meta.
 *
 * - The jobs tick syncs linked ad accounts that are due: the last 3 days (today and the days Meta still corrects) about
 *   once an hour, and once per account a backfill of older days, 14 days per step, back to META_INSIGHTS_BACKFILL_DAYS
 *   (90 by default, at most 400).
 * - Pages refresh stale accounts right after the person's own read of their linked ad accounts (stale-while-revalidate:
 *   the page shows what's stored, the refresh runs after the reply).
 * - Meta's rate limit stops the run and holds the account back 15 minutes; a missing or refused token, 6 hours. Numbers
 *   already saved stay.
 *
 * Writes go through app.meta_insights_* for the server's service role only; people read with RLS (Meta Ads or Reporting).
 */

type Run = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
type Fetch = typeof fetch;
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** What the sync asks Meta for, per ad and day. */
export const META_INSIGHT_FIELDS = [
  "date_start",
  "account_currency",
  "campaign_id",
  "campaign_name",
  "adset_id",
  "adset_name",
  "ad_id",
  "ad_name",
  "spend",
  "impressions",
  "reach",
  "frequency",
  "clicks",
  "inline_link_clicks",
  "outbound_clicks",
  "unique_outbound_clicks",
  "unique_outbound_clicks_ctr",
  "cpm",
  "cpc",
  "ctr",
  "actions",
  "action_values",
  "conversions",
  "conversion_values",
  "video_p25_watched_actions",
  "video_p50_watched_actions",
  "video_p75_watched_actions",
  "video_p100_watched_actions",
  "video_thruplay_watched_actions",
] as const;

// The same action types the dashboard counts (meta-ads.ts STANDARD_EVENTS), first match wins.
const LEAD_ACTIONS = ["lead", "offsite_conversion.fb_pixel_lead", "onsite_conversion.lead_grouped"];
const PURCHASE_ACTIONS = ["purchase", "omni_purchase", "offsite_conversion.fb_pixel_purchase", "onsite_web_purchase"];
const ADD_TO_CART_ACTIONS = ["add_to_cart", "omni_add_to_cart", "offsite_conversion.fb_pixel_add_to_cart"];

type ActionList = { action_type: string; value: string }[] | undefined;
const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const first = (list: ActionList, types: string[]) => {
  if (!Array.isArray(list)) return 0;
  for (const type of types) {
    const hit = list.find((a) => a.action_type === type);
    if (hit) return num(hit.value);
  }
  return 0;
};
/** Meta sends some counts as a list of {action_type, value} (outbound clicks, video watches): their sum. */
const total = (list: unknown) => (Array.isArray(list) ? list.reduce((s: number, a: Row) => s + num(a?.value), 0) : num(list));

export type InsightRow = Record<string, string | number | null | ActionList>;

/** One row from Meta's insights (level ad, one day) as the database stores it. */
export function insightRow(r: Row, status: string | null = null, currency: string | null = null): InsightRow {
  const actions = mergeActionLists(r.actions, r.conversions);
  const values = mergeActionLists(r.action_values, r.conversion_values);
  return {
    date: String(r.date_start ?? ""),
    ad_id: String(r.ad_id ?? ""),
    ad_name: r.ad_name ?? null,
    campaign_id: r.campaign_id ?? null,
    campaign_name: r.campaign_name ?? null,
    adset_id: r.adset_id ?? null,
    adset_name: r.adset_name ?? null,
    currency: r.account_currency ?? currency,
    status,
    spend: num(r.spend),
    impressions: num(r.impressions),
    reach: num(r.reach),
    frequency: r.frequency == null ? null : num(r.frequency),
    clicks: num(r.clicks),
    inline_link_clicks: num(r.inline_link_clicks),
    outbound_clicks: total(r.outbound_clicks),
    unique_outbound_clicks: total(r.unique_outbound_clicks),
    ...(r.unique_outbound_clicks_ctr != null ? { unique_outbound_clicks_ctr: total(r.unique_outbound_clicks_ctr) } : {}),
    ...(r.cpm != null ? { cpm: num(r.cpm) } : {}),
    ...(r.cpc != null ? { cpc: num(r.cpc) } : {}),
    ...(r.ctr != null ? { ctr: num(r.ctr) } : {}),
    actions: r.actions ?? null,
    action_values: r.action_values ?? null,
    conversions: r.conversions ?? null,
    conversion_values: r.conversion_values ?? null,
    video_3s_plays: first(actions, ["video_view"]),
    video_p25_watched: total(r.video_p25_watched_actions),
    video_p50_watched: total(r.video_p50_watched_actions),
    video_p75_watched: total(r.video_p75_watched_actions),
    video_p100_watched: total(r.video_p100_watched_actions),
    video_thruplay: total(r.video_thruplay_watched_actions),
    add_to_cart: first(actions, ADD_TO_CART_ACTIONS),
    meta_leads: first(actions, LEAD_ACTIONS),
    meta_purchases: first(actions, PURCHASE_ACTIONS),
    meta_purchase_value: first(values, PURCHASE_ACTIONS),
  };
}

/** Ad-level daily insights for an ad account between two days (inclusive), with each ad's current status. */
export async function fetchDailyInsights(client: MetaClient, adAccountId: string, since: string, until: string, opts: { currency?: string | null; statuses?: Map<string, string> } = {}) {
  const rows = await client.graphAll(
    `${adAccountId}/insights`,
    { level: "ad", time_increment: 1, time_range: { since, until }, fields: META_INSIGHT_FIELDS.join(","), limit: 500 },
    40,
  );
  return rows.map((r) => insightRow(r, opts.statuses?.get(String(r.ad_id)) ?? null, opts.currency ?? null));
}

/** What the sync asks Meta for about each ad: its status, where it sits, and its creative (docs/META_ADS.md "Creatives"). */
export const META_AD_FIELDS =
  "id,name,effective_status,campaign_id,adset_id,preview_shareable_link," +
  "creative.thumbnail_width(600).thumbnail_height(600){id,thumbnail_url,image_url,body,title,call_to_action_type,object_type,video_id}";

export type AdCatalog = { statuses: Map<string, string>; creatives: Record<string, string | null>[] };

/** One ad from Meta's /ads as app.meta_creatives_save takes it. */
export function creativeRow(r: Row): Record<string, string | null> {
  const c = (r?.creative ?? {}) as Row;
  const s = (v: unknown) => (v == null || v === "" ? null : String(v));
  return {
    ad_id: s(r?.id),
    ad_name: s(r?.name),
    campaign_id: s(r?.campaign_id),
    adset_id: s(r?.adset_id),
    effective_status: s(r?.effective_status),
    creative_id: s(c.id),
    thumbnail_url: s(c.thumbnail_url),
    image_url: s(c.image_url),
    body: s(c.body),
    title: s(c.title),
    call_to_action_type: s(c.call_to_action_type),
    object_type: s(c.object_type),
    video_id: s(c.video_id),
    preview_url: s(r?.preview_shareable_link),
  };
}

/**
 * Each ad's effective status (ACTIVE, PAUSED, …) for the rows of the recent days, and its creative for the Creatives
 * leaderboard. Best effort: when Meta refuses the creative fields, statuses alone; when that fails too, nothing.
 */
async function adCatalog(client: MetaClient, adAccountId: string): Promise<AdCatalog> {
  let rows = await client.graphAll(`${adAccountId}/ads`, { fields: META_AD_FIELDS, limit: 200 }, 25).catch(() => null);
  const withCreatives = !!rows;
  rows ??= await client.graphAll(`${adAccountId}/ads`, { fields: "id,effective_status", limit: 500 }, 10).catch(() => []);
  const ads = rows.filter((r) => r?.id);
  return {
    statuses: new Map(ads.map((r) => [String(r.id), String(r.effective_status ?? "")])),
    creatives: withCreatives ? ads.map(creativeRow) : [],
  };
}

type Due = {
  account_id: string;
  agency_id: string;
  sub_account_id: string;
  ad_account_id: string;
  currency: string | null;
  source: string;
  encrypted_token: string | null;
  encrypted_app_secret: string | null;
  token_source: string | null;
  synced_at: Date | string | null;
  backfilled_from: string | null;
  backfill_done: boolean;
};

export type MetaInsightsSyncResult = { accounts: number; rows: number; failed: number; rateLimited: boolean };

/** How far back the one-time backfill goes (days, today included). */
export const metaInsightsBackfillDays = (env = process.env) => Math.min(Math.max(Math.round(Number(env.META_INSIGHTS_BACKFILL_DAYS) || 90), 3), 400);
const RECENT_DAYS = 3;
const BACKFILL_STEP_DAYS = 14;
const asDate = (v: Date | string | null) => (v ? String(v instanceof Date ? v.toISOString() : v).slice(0, 10) : null);

/** Accounts already being synced in this server instance (a page refresh and the tick don't both run one). */
const inFlight = new Set<string>();

/**
 * Syncs linked ad accounts that are due (or just `accountIds`, the ones a person's own read returned): first the recent
 * days if they're older than `minAgeMinutes`, then one backfill step. `run` is the service role (withService).
 */
export async function runMetaInsightsSync(
  run: Run,
  opts: { accountIds?: string[]; limit?: number; minAgeMinutes?: number; deadline?: number; fetch?: Fetch; now?: Date; backfillDays?: number } = {},
): Promise<MetaInsightsSyncResult> {
  const out: MetaInsightsSyncResult = { accounts: 0, rows: 0, failed: 0, rateLimited: false };
  if (opts.accountIds && !opts.accountIds.length) return out;
  const minAge = opts.minAgeMinutes ?? 55;
  const ids = opts.accountIds ? sql`array[${sql.join(opts.accountIds.map((id) => sql`${id}::uuid`), sql`, `)}]` : sql`null::uuid[]`;
  const due = await run((tx) => tx.execute<Due>(sql`select * from app.meta_insights_due(${opts.limit ?? 5}, ${ids}, ${minAge})`));
  const now = opts.now ?? new Date();
  const today = todayIso(now);
  const floor = addDaysIso(today, -((opts.backfillDays ?? metaInsightsBackfillDays()) - 1));
  const fail = (t: Due, message: string, minutes: number) => run((tx) => tx.execute(sql`select app.meta_insights_fail(${t.account_id}::uuid, ${message}, ${minutes})`));
  const save = (t: Due, since: string, until: string, rows: InsightRow[], recent: boolean, from: string | null, done: boolean) =>
    run((tx) => tx.execute<{ n: number }>(sql`select app.meta_insights_save(${t.account_id}::uuid, ${since}::date, ${until}::date, ${JSON.stringify(rows)}::jsonb, ${recent}, ${from}::date, ${done}) as n`)).then((r) => Number(r[0]?.n ?? 0));

  for (const t of due) {
    if (out.rateLimited || (opts.deadline && Date.now() > opts.deadline)) break;
    if (inFlight.has(t.account_id)) continue;
    inFlight.add(t.account_id);
    try {
      if (!t.encrypted_token) {
        await fail(t, t.source === "client" ? "The client's own Meta connection is missing." : "Meta isn't connected for this ad account yet.", 360);
        out.failed += 1;
        continue;
      }
      const client = new MetaClient(decryptSecret(t.encrypted_token), metaAppSecretFor(t), opts.fetch ?? fetch);
      const syncedAt = t.synced_at ? new Date(t.synced_at) : null;
      let from = asDate(t.backfilled_from);
      // The recent days, when they're stale (by the clock that stamped them, not the report's `now`).
      if (!syncedAt || Date.now() - syncedAt.getTime() >= minAge * 60_000) {
        const since = addDaysIso(today, -(RECENT_DAYS - 1));
        const catalog = await adCatalog(client, t.ad_account_id);
        const rows = await fetchDailyInsights(client, t.ad_account_id, since, today, { currency: t.currency, statuses: catalog.statuses });
        from = from && from < since ? from : since;
        out.rows += await save(t, since, today, rows, true, from, from <= floor);
        // The ads' creatives, for the Creatives leaderboard (best effort: the numbers above are already saved).
        if (catalog.creatives.length) {
          await run((tx) => tx.execute(sql`select app.meta_creatives_save(${t.account_id}::uuid, ${JSON.stringify(catalog.creatives)}::jsonb)`)).catch((error) =>
            console.error("meta creatives save failed", error instanceof Error ? error.message : "error"),
          );
        }
      }
      // Then one step of the backfill, older days first missing.
      if (!t.backfill_done && from && from > floor && !(opts.deadline && Date.now() > opts.deadline)) {
        const end = addDaysIso(from, -1);
        const start = addDaysIso(end, -(BACKFILL_STEP_DAYS - 1)) < floor ? floor : addDaysIso(end, -(BACKFILL_STEP_DAYS - 1));
        const rows = await fetchDailyInsights(client, t.ad_account_id, start, end, { currency: t.currency });
        out.rows += await save(t, start, end, rows, false, start, start <= floor);
      }
      out.accounts += 1;
    } catch (error) {
      out.failed += 1;
      if (error instanceof AdsError) {
        if (error.code === "rate_limited") out.rateLimited = true;
        const minutes = error.code === "rate_limited" ? 15 : error.code === "token" || error.code === "no_access" ? 360 : 60;
        await fail(t, error.message, minutes).catch(() => undefined);
      } else {
        console.error("meta insights sync failed", error instanceof Error ? error.message : "error");
        await fail(t, "Couldn't save Meta's numbers. It will be tried again.", 30).catch(() => undefined);
      }
    } finally {
      inFlight.delete(t.account_id);
    }
  }
  return out;
}

// ── Reading (as the person: RLS, Meta Ads or Reporting) ─────────────────────────────────────────────────────────────

export type MetaSpendGroup = {
  currency: string;
  spend: number;
  impressions: number;
  clicks: number;
  linkClicks: number;
  metaLeads: number;
  metaPurchases: number;
  metaPurchaseValue: number;
  /** Daily reach added up; outbound clicks; video plays (3 s) and how far they were watched. Optional: older callers. */
  reach?: number;
  outboundClicks?: number;
  uniqueOutboundClicks?: number;
  addToCart?: number;
  video?: { plays3s: number; p25: number; p50: number; p75: number; p100: number; thruplay: number };
};

export type MetaInsightsTotals = {
  /** One group per currency (never added together), biggest spend first. */
  groups: MetaSpendGroup[];
  /** The oldest "recent days" sync among the accounts (null: none synced yet). */
  syncedAt: Date | null;
  /** Ad accounts with a sync state, and the errors kept for them. */
  synced: number;
  errors: { adAccountId: string; error: string }[];
};

/**
 * Meta's stored numbers for a client account over a range (days as Meta reports them; lifetime when since/until are
 * empty), added up per currency. `adAccountIds` narrows it to some linked ad accounts (act_…).
 */
export async function metaInsightsTotals(tx: UserTx, subAccountId: string, range: { since: string; until: string }, adAccountIds?: string[]): Promise<MetaInsightsTotals> {
  const where: SQL[] = [eq(metaDailyInsights.subAccountId, subAccountId)];
  if (ISO_DATE.test(range.since) && ISO_DATE.test(range.until)) where.push(gte(metaDailyInsights.date, range.since), lte(metaDailyInsights.date, range.until));
  if (adAccountIds) where.push(adAccountIds.length ? inArray(metaDailyInsights.adAccountId, adAccountIds) : sql`false`);
  const stateWhere: SQL[] = [eq(metaInsightsSync.subAccountId, subAccountId)];
  if (adAccountIds) stateWhere.push(adAccountIds.length ? inArray(metaInsightsSync.adAccountId, adAccountIds) : sql`false`);
  const [groups, states] = await Promise.all([
    tx
      .select({
        currency: sql<string>`coalesce(${metaDailyInsights.currency}, 'INR')`,
        spend: sql<string>`coalesce(sum(${metaDailyInsights.spend}), 0)`,
        impressions: sql<string>`coalesce(sum(${metaDailyInsights.impressions}), 0)`,
        clicks: sql<string>`coalesce(sum(${metaDailyInsights.clicks}), 0)`,
        linkClicks: sql<string>`coalesce(sum(${metaDailyInsights.inlineLinkClicks}), 0)`,
        metaLeads: sql<string>`coalesce(sum(${metaDailyInsights.metaLeads}), 0)`,
        metaPurchases: sql<string>`coalesce(sum(${metaDailyInsights.metaPurchases}), 0)`,
        metaPurchaseValue: sql<string>`coalesce(sum(${metaDailyInsights.metaPurchaseValue}), 0)`,
        reach: sql<string>`coalesce(sum(${metaDailyInsights.reach}), 0)`,
        outboundClicks: sql<string>`coalesce(sum(${metaDailyInsights.outboundClicks}), 0)`,
        uniqueOutboundClicks: sql<string>`coalesce(sum(${metaDailyInsights.uniqueOutboundClicks}), 0)`,
        addToCart: sql<string>`coalesce(sum(${metaDailyInsights.addToCart}), 0)`,
        plays3s: sql<string>`coalesce(sum(${metaDailyInsights.video3sPlays}), 0)`,
        p25: sql<string>`coalesce(sum(${metaDailyInsights.videoP25Watched}), 0)`,
        p50: sql<string>`coalesce(sum(${metaDailyInsights.videoP50Watched}), 0)`,
        p75: sql<string>`coalesce(sum(${metaDailyInsights.videoP75Watched}), 0)`,
        p100: sql<string>`coalesce(sum(${metaDailyInsights.videoP100Watched}), 0)`,
        thruplay: sql<string>`coalesce(sum(${metaDailyInsights.videoThruplay}), 0)`,
      })
      .from(metaDailyInsights)
      .where(and(...where))
      .groupBy(sql`1`)
      .orderBy(desc(sql`2`)),
    tx.select({ adAccountId: metaInsightsSync.adAccountId, syncedAt: metaInsightsSync.syncedAt, error: metaInsightsSync.error }).from(metaInsightsSync).where(and(...stateWhere)),
  ]);
  const syncedTimes = states.map((s) => s.syncedAt).filter((d): d is Date => !!d);
  return {
    groups: groups.map((g) => ({
      currency: g.currency,
      spend: num(g.spend),
      impressions: num(g.impressions),
      clicks: num(g.clicks),
      linkClicks: num(g.linkClicks),
      metaLeads: num(g.metaLeads),
      metaPurchases: num(g.metaPurchases),
      metaPurchaseValue: num(g.metaPurchaseValue),
      reach: num(g.reach),
      outboundClicks: num(g.outboundClicks),
      uniqueOutboundClicks: num(g.uniqueOutboundClicks),
      addToCart: num(g.addToCart),
      video: { plays3s: num(g.plays3s), p25: num(g.p25), p50: num(g.p50), p75: num(g.p75), p100: num(g.p100), thruplay: num(g.thruplay) },
    })),
    syncedAt: syncedTimes.length === states.length && syncedTimes.length ? new Date(Math.min(...syncedTimes.map((d) => d.getTime()))) : null,
    synced: syncedTimes.length,
    errors: states.filter((s) => s.error).map((s) => ({ adAccountId: s.adAccountId, error: s.error! })),
  };
}
