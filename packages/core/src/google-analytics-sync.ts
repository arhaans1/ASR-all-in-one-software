import { gaDailyMetrics, gaSync, type UserTx } from "@asr/db";
import { and, desc, eq, gte, lte, sql, type SQL } from "drizzle-orm";
import { GaError, gaBatchRunReports, gaClientFor } from "./google-analytics";
import { addDaysIso, ISO_DATE, rangeLength, todayIso } from "./meta-ads-metrics";

/**
 * GA4 daily snapshots (docs/GOOGLE_ANALYTICS.md "Daily snapshots"), the same way as Meta's daily insights: the jobs tick
 * syncs linked properties that are due (the last 3 days about once an hour, then a 30-day step of history until
 * GA_BACKFILL_DAYS, 90 by default), and Reporting refreshes stale ones right after the person's own read of the link
 * (stale-while-revalidate). Google's quota holds the account back 15 minutes; a refused connection 6 hours.
 *
 * Writes go through app.ga_sync_* for the server's service role only; people read with RLS (Reporting).
 */

type Run = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
type Fetch = typeof fetch;
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export const GA_METRICS = ["sessions", "totalUsers", "newUsers", "activeUsers", "engagedSessions", "userEngagementDuration", "keyEvents"] as const;
/** Each breakdown and its GA4 dimensions (after `date`). */
export const GA_BREAKDOWNS = {
  total: [],
  location: ["country", "region", "city"],
  source: ["sessionSource", "sessionMedium", "sessionCampaignName"],
  landing: ["landingPage"],
  device: ["deviceCategory"],
} as const satisfies Record<string, readonly string[]>;
export type GaKind = keyof typeof GA_BREAKDOWNS;

/** One stored row, as app.ga_sync_save takes it. */
export type GaRow = {
  date: string;
  kind: GaKind;
  dim1: string;
  dim2: string;
  dim3: string;
  sessions: number;
  total_users: number;
  new_users: number;
  active_users: number;
  engaged_sessions: number;
  engagement_seconds: number;
  key_events: number;
};

const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
/** GA4 dates are YYYYMMDD. */
export const gaDate = (v: string) => (/^\d{8}$/.test(v) ? `${v.slice(0, 4)}-${v.slice(4, 6)}-${v.slice(6, 8)}` : "");

/** The 5 runReport requests (one per breakdown) for a range. `conversions`: older properties' name for key events. */
export function gaReportRequests(since: string, until: string, opts: { conversions?: boolean } = {}): Json[] {
  const metrics = GA_METRICS.map((name) => ({ name: name === "keyEvents" && opts.conversions ? "conversions" : name }));
  return (Object.keys(GA_BREAKDOWNS) as GaKind[]).map((kind) => ({
    dateRanges: [{ startDate: since, endDate: until }],
    dimensions: [{ name: "date" }, ...GA_BREAKDOWNS[kind].map((name) => ({ name }))],
    metrics,
    limit: kind === "total" ? 1000 : 25000,
    orderBys: [{ metric: { metricName: "sessions" }, desc: true }],
    keepEmptyRows: false,
  }));
}

/** Google's batchRunReports answer as stored rows (in the order of gaReportRequests). */
export function gaRowsFromReports(reports: Json[]): GaRow[] {
  const kinds = Object.keys(GA_BREAKDOWNS) as GaKind[];
  const out: GaRow[] = [];
  reports.forEach((report, i) => {
    const kind = kinds[i];
    if (!kind) return;
    for (const r of (report?.rows ?? []) as Json[]) {
      const dims = ((r.dimensionValues ?? []) as Json[]).map((d) => String(d?.value ?? ""));
      const m = ((r.metricValues ?? []) as Json[]).map((v) => num(v?.value));
      const date = gaDate(dims[0] ?? "");
      if (!date) continue;
      out.push({
        date,
        kind,
        dim1: (dims[1] ?? "").slice(0, 300),
        dim2: (dims[2] ?? "").slice(0, 300),
        dim3: (dims[3] ?? "").slice(0, 300),
        sessions: m[0] ?? 0,
        total_users: m[1] ?? 0,
        new_users: m[2] ?? 0,
        active_users: m[3] ?? 0,
        engaged_sessions: m[4] ?? 0,
        engagement_seconds: m[5] ?? 0,
        key_events: m[6] ?? 0,
      });
    }
  });
  return out;
}

/** Fetches every breakdown for a range in one batchRunReports call (falling back to `conversions` on older properties). */
export async function fetchGaDays(client: Parameters<typeof gaBatchRunReports>[0], propertyId: string, since: string, until: string): Promise<GaRow[]> {
  try {
    const data = await gaBatchRunReports(client, propertyId, gaReportRequests(since, until));
    return gaRowsFromReports(data.reports ?? []);
  } catch (error) {
    if (!(error instanceof GaError && error.code === "invalid" && /keyEvents/i.test(error.message))) throw error;
    const data = await gaBatchRunReports(client, propertyId, gaReportRequests(since, until, { conversions: true }));
    return gaRowsFromReports(data.reports ?? []);
  }
}

type Due = {
  sub_account_id: string;
  agency_id: string;
  property_id: string;
  source: string;
  encrypted_refresh_token: string | null;
  synced_at: Date | string | null;
  backfilled_from: string | Date | null;
  backfill_done: boolean;
};

export type GaSyncResult = { accounts: number; rows: number; failed: number; rateLimited: boolean };

/** How far back the one-time backfill goes (days, today included). */
export const gaBackfillDays = (env = process.env) => Math.min(Math.max(Math.round(Number(env.GA_BACKFILL_DAYS) || 90), 3), 400);
const RECENT_DAYS = 3;
const BACKFILL_STEP_DAYS = 30;
const asDate = (v: Date | string | null) => (v ? String(v instanceof Date ? v.toISOString() : v).slice(0, 10) : null);
const inFlight = new Set<string>();

/**
 * Syncs linked GA4 properties that are due (or just `subAccountIds`, the ones a person's own read returned): first the
 * recent days if they're older than `minAgeMinutes`, then one backfill step. `run` is the service role (withService).
 */
export async function runGaSync(
  run: Run,
  opts: { subAccountIds?: string[]; limit?: number; minAgeMinutes?: number; deadline?: number; fetch?: Fetch; now?: Date; backfillDays?: number } = {},
): Promise<GaSyncResult> {
  const out: GaSyncResult = { accounts: 0, rows: 0, failed: 0, rateLimited: false };
  if (opts.subAccountIds && !opts.subAccountIds.length) return out;
  const minAge = opts.minAgeMinutes ?? 55;
  const ids = opts.subAccountIds ? sql`array[${sql.join(opts.subAccountIds.map((id) => sql`${id}::uuid`), sql`, `)}]` : sql`null::uuid[]`;
  const due = await run((tx) => tx.execute<Due>(sql`select * from app.ga_sync_due(${opts.limit ?? 5}, ${ids}, ${minAge})`));
  const today = todayIso(opts.now ?? new Date());
  const floor = addDaysIso(today, -((opts.backfillDays ?? gaBackfillDays()) - 1));
  const fail = (t: Due, message: string, minutes: number) => run((tx) => tx.execute(sql`select app.ga_sync_fail(${t.sub_account_id}::uuid, ${t.property_id}, ${message}, ${minutes})`));
  const save = (t: Due, since: string, until: string, rows: GaRow[], recent: boolean, from: string | null, done: boolean) =>
    run((tx) =>
      tx.execute<{ n: number }>(sql`select app.ga_sync_save(${t.sub_account_id}::uuid, ${t.property_id}, ${since}::date, ${until}::date, ${JSON.stringify(rows)}::jsonb, ${recent}, ${from}::date, ${done}) as n`),
    ).then((r) => Number(r[0]?.n ?? 0));

  for (const t of due) {
    if (out.rateLimited || (opts.deadline && Date.now() > opts.deadline)) break;
    if (inFlight.has(t.sub_account_id)) continue;
    inFlight.add(t.sub_account_id);
    try {
      if (!t.encrypted_refresh_token) {
        await fail(t, t.source === "client" ? "The client's own Google connection is missing. Connect Google Analytics again." : "The agency's Google account isn't connected.", 360);
        out.failed += 1;
        continue;
      }
      const client = await gaClientFor(t.encrypted_refresh_token, { fetch: opts.fetch });
      const syncedAt = t.synced_at ? new Date(t.synced_at) : null;
      let from = asDate(t.backfilled_from);
      if (!syncedAt || Date.now() - syncedAt.getTime() >= minAge * 60_000) {
        const since = addDaysIso(today, -(RECENT_DAYS - 1));
        const rows = await fetchGaDays(client, t.property_id, since, today);
        from = from && from < since ? from : since;
        out.rows += await save(t, since, today, rows, true, from, from <= floor);
      }
      if (!t.backfill_done && from && from > floor && !(opts.deadline && Date.now() > opts.deadline)) {
        const end = addDaysIso(from, -1);
        const step = addDaysIso(end, -(BACKFILL_STEP_DAYS - 1));
        const start = step < floor ? floor : step;
        const rows = await fetchGaDays(client, t.property_id, start, end);
        out.rows += await save(t, start, end, rows, false, start, start <= floor);
      }
      out.accounts += 1;
    } catch (error) {
      out.failed += 1;
      if (error instanceof GaError) {
        if (error.code === "rate_limited") out.rateLimited = true;
        const minutes = error.code === "rate_limited" ? 15 : error.code === "token" || error.code === "no_access" ? 360 : 60;
        await fail(t, error.message, minutes).catch(() => undefined);
      } else {
        console.error("ga sync failed", error instanceof Error ? error.message : "error");
        await fail(t, "Couldn't save Google Analytics' numbers. It will be tried again.", 30).catch(() => undefined);
      }
    } finally {
      inFlight.delete(t.sub_account_id);
    }
  }
  return out;
}

// ── Dates ────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The Google Analytics tab's date presets ("Last N days" ends yesterday, as in GA's own reports) and Custom. */
export const GA_PRESETS = [
  { id: "last_7d", label: "Last 7 days" },
  { id: "last_30d", label: "Last 30 days" },
  { id: "last_90d", label: "Last 90 days" },
] as const;

export type GaSelection = { preset: "last_7d" | "last_30d" | "last_90d" | "custom"; since: string; until: string };

export function gaSelection(params: { range?: string; since?: string; until?: string }, now = new Date()): GaSelection {
  const today = todayIso(now);
  if (params.range === "last_7d") return { preset: "last_7d", since: addDaysIso(today, -7), until: addDaysIso(today, -1) };
  if (params.range === "last_90d") return { preset: "last_90d", since: addDaysIso(today, -90), until: addDaysIso(today, -1) };
  if (params.range !== "last_30d" && params.since && params.until && ISO_DATE.test(params.since) && ISO_DATE.test(params.until) && params.since <= params.until && rangeLength(params.since, params.until) <= 400) {
    return { preset: "custom", since: params.since, until: params.until };
  }
  return { preset: "last_30d", since: addDaysIso(today, -30), until: addDaysIso(today, -1) };
}

// ── Reading (as the person: RLS, Reporting) ──────────────────────────────────────────────────────────────────────────

export type GaTotals = {
  sessions: number;
  totalUsers: number;
  newUsers: number;
  activeUsers: number;
  engagedSessions: number;
  engagementSeconds: number;
  keyEvents: number;
};
export type GaRates = GaTotals & { bounceRate: number | null; engagementRate: number | null; avgEngagementSeconds: number | null };
export type GaBreakdownRow = GaRates & { dim1: string; dim2: string; dim3: string };

/** Bounce rate (1 − engaged ÷ sessions), engagement rate and average engagement time per active user. */
export function gaRates(t: GaTotals): GaRates {
  return {
    ...t,
    engagementRate: t.sessions ? t.engagedSessions / t.sessions : null,
    bounceRate: t.sessions ? 1 - t.engagedSessions / t.sessions : null,
    avgEngagementSeconds: t.activeUsers ? t.engagementSeconds / t.activeUsers : null,
  };
}

const sums = {
  sessions: sql<string>`coalesce(sum(${gaDailyMetrics.sessions}), 0)`,
  totalUsers: sql<string>`coalesce(sum(${gaDailyMetrics.totalUsers}), 0)`,
  newUsers: sql<string>`coalesce(sum(${gaDailyMetrics.newUsers}), 0)`,
  activeUsers: sql<string>`coalesce(sum(${gaDailyMetrics.activeUsers}), 0)`,
  engagedSessions: sql<string>`coalesce(sum(${gaDailyMetrics.engagedSessions}), 0)`,
  engagementSeconds: sql<string>`coalesce(sum(${gaDailyMetrics.engagementSeconds}), 0)`,
  keyEvents: sql<string>`coalesce(sum(${gaDailyMetrics.keyEvents}), 0)`,
};
const toTotals = (r: Record<keyof typeof sums, string | number> | undefined): GaTotals => ({
  sessions: num(r?.sessions),
  totalUsers: num(r?.totalUsers),
  newUsers: num(r?.newUsers),
  activeUsers: num(r?.activeUsers),
  engagedSessions: num(r?.engagedSessions),
  engagementSeconds: num(r?.engagementSeconds),
  keyEvents: num(r?.keyEvents),
});

export type GaReport = {
  propertyId: string;
  totals: GaRates;
  previous: GaRates;
  days: { day: string; sessions: number; users: number; keyEvents: number }[];
  countries: GaBreakdownRow[];
  regions: GaBreakdownRow[];
  cities: GaBreakdownRow[];
  sources: GaBreakdownRow[];
  campaigns: GaBreakdownRow[];
  landingPages: GaBreakdownRow[];
  devices: GaBreakdownRow[];
  sync: { syncedAt: Date | null; backfilledFrom: string | null; error: string | null };
};

/**
 * The stored GA4 numbers for a client account's linked property over a range (and the range just before it, for the
 * cards' change). Breakdowns are the top `top` rows by sessions. Users are added up day by day (GA's own users over
 * several days can be fewer: the same person on two days counts twice here).
 */
export async function gaReport(tx: UserTx, subAccountId: string, propertyId: string, range: { since: string; until: string }, opts: { top?: number } = {}): Promise<GaReport> {
  const top = Math.min(Math.max(opts.top ?? 25, 1), 200);
  const base = (kind: GaKind, since = range.since, until = range.until): SQL[] => [
    eq(gaDailyMetrics.subAccountId, subAccountId),
    eq(gaDailyMetrics.propertyId, propertyId),
    eq(gaDailyMetrics.kind, kind),
    gte(gaDailyMetrics.date, since),
    lte(gaDailyMetrics.date, until),
  ];
  const len = rangeLength(range.since, range.until);
  const prevUntil = addDaysIso(range.since, -1);
  const prevSince = addDaysIso(prevUntil, -(len - 1));
  const breakdown = async (kind: GaKind, dims: ("dim1" | "dim2" | "dim3")[], extra: SQL[] = []) => {
    const cols = Object.fromEntries(dims.map((d) => [d, gaDailyMetrics[d]])) as Record<string, (typeof gaDailyMetrics)["dim1"]>;
    const rows = await tx
      .select({ ...cols, ...sums })
      .from(gaDailyMetrics)
      .where(and(...base(kind), ...extra))
      .groupBy(...dims.map((d) => gaDailyMetrics[d]))
      .orderBy(desc(sums.sessions))
      .limit(top);
    return rows.map((r) => {
      const rec = r as Record<string, string | number>;
      return { dim1: String(rec.dim1 ?? ""), dim2: String(rec.dim2 ?? ""), dim3: String(rec.dim3 ?? ""), ...gaRates(toTotals(r as Record<keyof typeof sums, string>)) };
    });
  };
  const [[totals], [previous], days, countries, regions, cities, sources, campaigns, landingPages, devices, [state]] = await Promise.all([
    tx.select(sums).from(gaDailyMetrics).where(and(...base("total"))),
    tx.select(sums).from(gaDailyMetrics).where(and(...base("total", prevSince, prevUntil))),
    tx
      .select({ day: gaDailyMetrics.date, sessions: sums.sessions, users: sums.totalUsers, keyEvents: sums.keyEvents })
      .from(gaDailyMetrics)
      .where(and(...base("total")))
      .groupBy(gaDailyMetrics.date)
      .orderBy(gaDailyMetrics.date),
    breakdown("location", ["dim1"]),
    breakdown("location", ["dim1", "dim2"], [sql`${gaDailyMetrics.dim2} not in ('', '(not set)')`]),
    breakdown("location", ["dim1", "dim2", "dim3"], [sql`${gaDailyMetrics.dim3} not in ('', '(not set)')`]),
    breakdown("source", ["dim1", "dim2"]),
    breakdown("source", ["dim1", "dim2", "dim3"], [sql`${gaDailyMetrics.dim3} not in ('', '(not set)', '(direct)', '(organic)', '(referral)')`]),
    breakdown("landing", ["dim1"]),
    breakdown("device", ["dim1"]),
    tx
      .select({ syncedAt: gaSync.syncedAt, backfilledFrom: gaSync.backfilledFrom, error: gaSync.error })
      .from(gaSync)
      .where(and(eq(gaSync.subAccountId, subAccountId), eq(gaSync.propertyId, propertyId))),
  ]);
  // Every day of the range, with zeroes for days without traffic (the trend chart's x axis).
  const byDay = new Map(days.map((d) => [String(d.day), d]));
  const allDays: GaReport["days"] = [];
  for (let d = range.since, i = 0; d <= range.until && i < 400; d = addDaysIso(d, 1), i++) {
    const r = byDay.get(d);
    allDays.push({ day: d, sessions: num(r?.sessions), users: num(r?.users), keyEvents: num(r?.keyEvents) });
  }
  return {
    propertyId,
    totals: gaRates(toTotals(totals)),
    previous: gaRates(toTotals(previous)),
    days: allDays,
    countries,
    regions,
    cities,
    sources,
    campaigns,
    landingPages,
    devices,
    sync: { syncedAt: state?.syncedAt ?? null, backfilledFrom: state?.backfilledFrom ? String(state.backfilledFrom) : null, error: state?.error ?? null },
  };
}

/** "1m 05s" for an engagement time in seconds. */
export function formatDuration(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds)) return "—";
  const s = Math.round(seconds);
  return s >= 60 ? `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s` : `${s}s`;
}
