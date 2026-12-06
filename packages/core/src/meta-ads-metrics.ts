/**
 * Meta ad performance: types, labels, date ranges and number formats shared by the server report
 * and the dashboards (safe to import in the browser). Ported from the ASR project-management app.
 */

/** purchase / schedule: only ad sets optimising for the chosen events. auto: every ad set, each counting its own result. */
export type ResultType = "purchase" | "schedule" | "auto";

export interface ResultBreakdown {
  key: string;
  label: string;
  count: number;
}

export interface AdMetrics {
  spend: number;
  impressions: number;
  reach: number;
  cpm: number | null;
  linkClicks: number;
  outboundClicks: number;
  /** percent, e.g. 1.84 */
  uniqueOutboundCtr: number | null;
  lpv: number;
  costPerLpv: number | null;
  results: number;
  costPerResult: number | null;
  revenue: number;
  roas: number | null;
}

export interface DailyPoint {
  date: string;
  spend: number;
  results: number;
  revenue: number;
  lpv: number;
  impressions: number;
  outboundClicks: number;
  uniqueOutboundCtr: number | null;
}

export interface CampaignRow extends AdMetrics {
  id: string;
  name: string;
  /** What its results are, e.g. "Purchases"; "Mixed" for several kinds. */
  resultLabel: string | null;
  /** The ad account's name, in the "All accounts" view. */
  account?: string;
}

export interface AdRow extends AdMetrics {
  id: string;
  name: string;
  campaign: string;
  adset: string;
  resultLabel: string | null;
  thumbnail: string | null;
  isVideo: boolean;
  previewUrl: string | null;
  managerUrl: string;
  /** The ad account's name, in the "All accounts" view. */
  account?: string;
}

export interface AdsReport {
  audience: "team" | "client";
  account: { id: string; name: string; currency: string; timezone: string | null };
  resultType: ResultType;
  showRoas: boolean;
  breakdown: ResultBreakdown[];
  granularity: "day" | "week";
  campaignFilter: string | null;
  campaignCount: number;
  range: { since: string; until: string; preset: PresetId };
  previousRange: { since: string; until: string } | null;
  totals: AdMetrics;
  previous: AdMetrics | null;
  daily: DailyPoint[];
  campaigns?: CampaignRow[];
  ads?: AdRow[];
  updatedAt: string;
}

export type AdsErrorCode = "not_configured" | "not_linked" | "no_access" | "token" | "rate_limited" | "meta_error" | "bad_request";

export const resultLabels = (type: ResultType) =>
  type === "schedule"
    ? { plural: "Appointments", singular: "appointment", costLabel: "Cost per appointment" }
    : type === "auto"
      ? { plural: "Results", singular: "result", costLabel: "Cost per result" }
      : { plural: "Sales", singular: "sale", costLabel: "Cost per sale" };

export const RESULT_MODES: { id: ResultType; label: string; note: string }[] = [
  { id: "auto", label: "Match Ads Manager", note: "Every campaign, each counting the result it optimises for" },
  { id: "purchase", label: "Sales", note: "Only campaigns optimising for purchases (and chosen custom conversions). Shows ROAS." },
  { id: "schedule", label: "Appointments", note: "Only campaigns optimising for bookings (and chosen custom conversions)" },
];

// ── Dates (yyyy-mm-dd, India calendar for "today") ──────────────────────────────────────

export type PresetId = "today" | "yesterday" | "last_7d" | "last_14d" | "last_30d" | "this_month" | "last_month" | "maximum" | "custom";

export const PRESETS: { id: Exclude<PresetId, "custom">; label: string }[] = [
  { id: "today", label: "Today" },
  { id: "yesterday", label: "Yesterday" },
  { id: "last_7d", label: "Last 7 days" },
  { id: "last_14d", label: "Last 14 days" },
  { id: "last_30d", label: "Last 30 days" },
  { id: "this_month", label: "This month" },
  { id: "last_month", label: "Last month" },
  { id: "maximum", label: "Lifetime" },
];

export interface DateSelection {
  preset: PresetId;
  /** empty for lifetime */
  since: string;
  until: string;
}

export const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const parse = (d: string) => new Date(`${d}T00:00:00Z`);
const fmt = (d: Date) => d.toISOString().slice(0, 10);

/** Today's date in India. */
export const todayIso = (now = new Date()) => fmt(new Date(now.getTime() + IST_OFFSET_MS));
export const addDaysIso = (d: string, n: number) => {
  const x = parse(d);
  x.setUTCDate(x.getUTCDate() + n);
  return fmt(x);
};
export const rangeLength = (since: string, until: string) => Math.round((parse(until).getTime() - parse(since).getTime()) / 86_400_000) + 1;

/** "Last N days" ends yesterday, the same as Ads Manager. */
export function presetRange(preset: Exclude<PresetId, "custom">, now = new Date()): DateSelection {
  const today = todayIso(now);
  const day = (offset: number) => addDaysIso(today, offset);
  const monthStart = (d: string) => `${d.slice(0, 7)}-01`;
  switch (preset) {
    case "today":
      return { preset, since: today, until: today };
    case "yesterday":
      return { preset, since: day(-1), until: day(-1) };
    case "last_7d":
      return { preset, since: day(-7), until: day(-1) };
    case "last_14d":
      return { preset, since: day(-14), until: day(-1) };
    case "last_30d":
      return { preset, since: day(-30), until: day(-1) };
    case "this_month":
      return { preset, since: monthStart(today), until: today };
    case "last_month": {
      const lastDay = addDaysIso(monthStart(today), -1);
      return { preset, since: monthStart(lastDay), until: lastDay };
    }
    case "maximum":
      return { preset, since: "", until: "" };
  }
}

export const presetLabel = (preset: PresetId) => PRESETS.find((p) => p.id === preset)?.label ?? "Custom";

/** Reads a selection from URL parameters (falls back to the last 30 days). */
export function selectionFrom(params: { range?: string; since?: string; until?: string }, now = new Date()): DateSelection {
  const preset = PRESETS.find((p) => p.id === params.range)?.id;
  if (preset) return presetRange(preset, now);
  if (params.since && params.until && ISO_DATE.test(params.since) && ISO_DATE.test(params.until) && params.since <= params.until && rangeLength(params.since, params.until) <= 1150) {
    return { preset: "custom", since: params.since, until: params.until };
  }
  return presetRange("last_30d", now);
}

export function formatRange(since: string, until: string): string {
  if (!since || !until) return "";
  const f = (d: string, year: boolean) => parse(d).toLocaleDateString("en-IN", { day: "numeric", month: "short", ...(year ? { year: "numeric" } : {}), timeZone: "UTC" });
  if (since === until) return f(since, true);
  return since.slice(0, 4) === until.slice(0, 4) ? `${f(since, false)} – ${f(until, true)}` : `${f(since, true)} – ${f(until, true)}`;
}

// ── Numbers ────────────────────────────────────────────────────────────────────────────

const safeCurrency = (c: string) => (/^[A-Z]{3}$/.test(c) ? c : "INR");

export function formatAdMoney(value: number | null | undefined, currency: string, opts: { compact?: boolean } = {}): string {
  if (value == null || !Number.isFinite(value)) return "—";
  const cur = safeCurrency(currency);
  if (opts.compact && Math.abs(value) >= 1000) return new Intl.NumberFormat("en-IN", { style: "currency", currency: cur, notation: "compact", maximumFractionDigits: 1 }).format(value);
  const decimals = Math.abs(value) < 1000 ? 2 : 0;
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: cur, minimumFractionDigits: decimals, maximumFractionDigits: decimals }).format(value);
}

export function formatCount(value: number | null | undefined, opts: { compact?: boolean } = {}): string {
  if (value == null || !Number.isFinite(value)) return "—";
  if (opts.compact && Math.abs(value) >= 10000) return new Intl.NumberFormat("en-IN", { notation: "compact", maximumFractionDigits: 1 }).format(value);
  return new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 }).format(value);
}

export const formatPercent = (v: number | null | undefined, decimals = 2) => (v == null || !Number.isFinite(v) ? "—" : `${v.toFixed(decimals)}%`);
export const formatRoas = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? "—" : `${v.toFixed(2)}x`);

/** Percentage change, or null when there is nothing to compare against. */
export function percentChange(current: number | null, previous: number | null | undefined): number | null {
  if (current === null || previous == null || !Number.isFinite(previous) || previous === 0) return null;
  return ((current - previous) / Math.abs(previous)) * 100;
}

// ── Metric catalogue ───────────────────────────────────────────────────────────────────

export type MetricKey = "spend" | "results" | "costPerResult" | "roas" | "lpv" | "costPerLpv" | "uniqueOutboundCtr" | "cpm" | "impressions" | "reach" | "outboundClicks" | "revenue";

export interface MetricDef {
  key: MetricKey;
  label: string;
  hint: string;
  lowerIsBetter?: boolean;
  format: (value: number | null, currency: string) => string;
  daily: (p: DailyPoint) => number | null;
}

export function metricDefs(type: ResultType): Record<MetricKey, MetricDef> {
  const labels = resultLabels(type);
  const money = (v: number | null, c: string) => formatAdMoney(v, c);
  const ratio = (a: number, b: number) => (b > 0 ? a / b : null);
  return {
    spend: { key: "spend", label: "Amount spent", hint: "Total spent on ads in this period.", format: money, daily: (p) => p.spend },
    results: {
      key: "results",
      label: labels.plural,
      hint:
        type === "schedule"
          ? "Appointments booked from appointment campaigns, as reported by the Meta pixel."
          : type === "auto"
            ? "Each campaign's own result, added up, as in the Results column in Ads Manager."
            : "Sales from sales campaigns, as reported by the Meta pixel.",
      format: (v) => formatCount(v),
      daily: (p) => p.results,
    },
    costPerResult: { key: "costPerResult", label: labels.costLabel, hint: `Amount spent ÷ ${labels.plural.toLowerCase()}.`, lowerIsBetter: true, format: money, daily: (p) => ratio(p.spend, p.results) },
    roas: { key: "roas", label: "ROAS", hint: "Purchase value ÷ amount spent.", format: (v) => formatRoas(v), daily: (p) => ratio(p.revenue, p.spend) },
    lpv: { key: "lpv", label: "Landing page views", hint: "People who clicked an ad and the landing page loaded.", format: (v) => formatCount(v), daily: (p) => p.lpv },
    costPerLpv: { key: "costPerLpv", label: "Cost per landing page view", hint: "Amount spent ÷ landing page views.", lowerIsBetter: true, format: money, daily: (p) => ratio(p.spend, p.lpv) },
    uniqueOutboundCtr: { key: "uniqueOutboundCtr", label: "Unique outbound CTR", hint: "Share of people reached who clicked through to the website.", format: (v) => formatPercent(v), daily: (p) => p.uniqueOutboundCtr },
    cpm: { key: "cpm", label: "CPM", hint: "Cost per 1,000 impressions.", lowerIsBetter: true, format: money, daily: (p) => (p.impressions > 0 ? (p.spend / p.impressions) * 1000 : null) },
    impressions: { key: "impressions", label: "Impressions", hint: "Times the ads were shown.", format: (v) => formatCount(v, { compact: true }), daily: (p) => p.impressions },
    reach: { key: "reach", label: "Reach", hint: "People who saw the ads at least once.", format: (v) => formatCount(v, { compact: true }), daily: () => null },
    outboundClicks: { key: "outboundClicks", label: "Outbound clicks", hint: "Clicks that led off Facebook and Instagram.", format: (v) => formatCount(v), daily: (p) => p.outboundClicks },
    revenue: { key: "revenue", label: "Purchase value", hint: "Value of purchases reported by the pixel.", format: money, daily: (p) => p.revenue },
  };
}

// ── Several ad accounts (docs/META_ADS.md "Several ad accounts") ───────────────────────────────

const div = (a: number, b: number) => (b > 0 ? a / b : null);
/** A rate averaged over its parts, weighted by impressions (parts without it are left out). */
function weighted(parts: { value: number | null; weight: number }[]): number | null {
  const known = parts.filter((p) => p.value != null && p.weight > 0);
  const w = known.reduce((s, p) => s + p.weight, 0);
  return w > 0 ? known.reduce((s, p) => s + p.value! * p.weight, 0) / w : null;
}

/** Adds up metrics of the same currency; costs and rates are worked out again from the sums. */
export function sumAdMetrics(list: AdMetrics[], showRoas: boolean): AdMetrics {
  const total = (k: "spend" | "impressions" | "reach" | "linkClicks" | "outboundClicks" | "lpv" | "results" | "revenue") => list.reduce((s, m) => s + (m[k] ?? 0), 0);
  const spend = total("spend");
  const impressions = total("impressions");
  const lpv = total("lpv");
  const results = total("results");
  const revenue = total("revenue");
  return {
    spend,
    impressions,
    reach: total("reach"),
    // Clients don't see CPM (null on every part): keep it hidden.
    cpm: list.some((m) => m.cpm != null) && impressions > 0 ? (spend / impressions) * 1000 : null,
    linkClicks: total("linkClicks"),
    outboundClicks: total("outboundClicks"),
    uniqueOutboundCtr: weighted(list.map((m) => ({ value: m.uniqueOutboundCtr, weight: m.impressions }))),
    lpv,
    costPerLpv: div(spend, lpv),
    results,
    costPerResult: div(spend, results),
    revenue,
    roas: showRoas ? div(revenue, spend) : null,
  };
}

/** One currency's ad accounts, added together. */
export interface AdsCurrencyGroup {
  currency: string;
  accounts: { id: string; name: string }[];
  report: AdsReport;
}

/**
 * The "All accounts" view: reports of several ad accounts added together. Amounts in different currencies are never
 * added up, so there is one group per currency (most spend first); a single account's report is returned as it is.
 */
export function combineAdsReports(reports: AdsReport[]): AdsCurrencyGroup[] {
  const byCurrency = new Map<string, AdsReport[]>();
  for (const r of reports) {
    const cur = (r.account.currency || "INR").toUpperCase();
    byCurrency.set(cur, [...(byCurrency.get(cur) ?? []), r]);
  }
  const groups = [...byCurrency.entries()].map(([currency, list]): AdsCurrencyGroup => ({
    currency,
    accounts: list.map((r) => ({ id: r.account.id, name: r.account.name })),
    report: list.length === 1 ? list[0]! : mergeReports(currency, list),
  }));
  return groups.sort((a, b) => b.report.totals.spend - a.report.totals.spend);
}

function mergeReports(currency: string, list: AdsReport[]): AdsReport {
  const first = list[0]!;
  const showRoas = list.some((r) => r.showRoas);
  const same = <T>(pick: (r: AdsReport) => T) => (list.every((r) => pick(r) === pick(first)) ? pick(first) : null);
  const breakdown = new Map<string, ResultBreakdown>();
  for (const b of list.flatMap((r) => r.breakdown)) {
    const e = breakdown.get(b.key) ?? { ...b, count: 0 };
    e.count += b.count;
    breakdown.set(b.key, e);
  }
  const days = new Map<string, DailyPoint[]>();
  for (const p of list.flatMap((r) => r.daily)) days.set(p.date, [...(days.get(p.date) ?? []), p]);
  const daily = [...days.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, ps]): DailyPoint => ({
      date,
      spend: ps.reduce((s, p) => s + p.spend, 0),
      results: ps.reduce((s, p) => s + p.results, 0),
      revenue: ps.reduce((s, p) => s + p.revenue, 0),
      lpv: ps.reduce((s, p) => s + p.lpv, 0),
      impressions: ps.reduce((s, p) => s + p.impressions, 0),
      outboundClicks: ps.reduce((s, p) => s + p.outboundClicks, 0),
      uniqueOutboundCtr: weighted(ps.map((p) => ({ value: p.uniqueOutboundCtr, weight: p.impressions }))),
    }));
  const since = list.map((r) => r.range.since).sort()[0]!;
  const until = list.map((r) => r.range.until).sort().pop()!;
  const bySpend = <T extends { spend: number }>(rows: T[]) => rows.sort((a, b) => b.spend - a.spend);
  const report: AdsReport = {
    audience: first.audience,
    account: { id: "all", name: `${list.length} ad accounts`, currency, timezone: same((r) => r.account.timezone) },
    resultType: same((r) => r.resultType) ?? "auto",
    showRoas,
    breakdown: [...breakdown.values()].sort((a, b) => b.count - a.count),
    granularity: list.some((r) => r.granularity === "week") ? "week" : "day",
    campaignFilter: same((r) => r.campaignFilter),
    campaignCount: list.reduce((s, r) => s + r.campaignCount, 0),
    range: { since, until, preset: first.range.preset },
    previousRange: same((r) => JSON.stringify(r.previousRange)) ? first.previousRange : null,
    totals: sumAdMetrics(list.map((r) => r.totals), showRoas),
    previous: list.every((r) => r.previous) ? sumAdMetrics(list.map((r) => r.previous!), showRoas) : null,
    daily,
    updatedAt: list.map((r) => r.updatedAt).sort()[0]!,
  };
  if (list.some((r) => r.campaigns)) report.campaigns = bySpend(list.flatMap((r) => (r.campaigns ?? []).map((c) => ({ ...c, account: r.account.name }))));
  if (list.some((r) => r.ads)) report.ads = bySpend(list.flatMap((r) => (r.ads ?? []).map((a) => ({ ...a, account: r.account.name }))));
  return report;
}
