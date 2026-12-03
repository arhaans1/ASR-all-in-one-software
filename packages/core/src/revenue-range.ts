import { z } from "zod";

/**
 * Browser-safe helpers for revenue reports: the date range (presets or a custom from/to, in India
 * time), month buckets, the monthly value of a plan, and the charges a plan is expected to make.
 */

export const IST = "Asia/Kolkata";
const IST_OFFSET_MS = 330 * 60_000;

export const RANGE_PRESETS = {
  "7d": "Last 7 days",
  "30d": "Last 30 days",
  "90d": "Last 90 days",
  this_month: "This month",
  last_month: "Last month",
  "12m": "Last 12 months",
  this_fy: "This financial year",
  last_fy: "Last financial year",
} as const;
export type RangePreset = keyof typeof RANGE_PRESETS | "custom";

export type RevenueRange = {
  preset: RangePreset;
  /** Inclusive first day and last day (YYYY-MM-DD, India time). */
  fromDay: string;
  toDay: string;
  /** Start of the first day and the end (exclusive) of the last day, as instants. */
  from: Date;
  to: Date;
  label: string;
  /** The same length just before, for "compared with the previous period". */
  previous: { from: Date; to: Date; fromDay: string; toDay: string };
};

const dayRe = /^\d{4}-\d{2}-\d{2}$/;
/** YYYY-MM-DD for an instant, in India time. */
export const istDay = (d: Date) => new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
/** The instant a day starts in India time. */
export const istStart = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) - IST_OFFSET_MS);
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
const validDay = (v: unknown) => typeof v === "string" && dayRe.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v);

const LABEL = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const fmtDay = (day: string) => LABEL.format(new Date(`${day}T00:00:00Z`));

/**
 * The range from the page's query (?range=30d, or ?from=2026-04-01&to=2026-06-30). Custom ranges are
 * limited to 3 years and can't end in the future; unknown values fall back to the last 30 days.
 */
export function parseRevenueRange(q: { range?: unknown; from?: unknown; to?: unknown }, now = new Date()): RevenueRange {
  const today = istDay(now);
  const preset = z.enum(Object.keys(RANGE_PRESETS) as [keyof typeof RANGE_PRESETS]).safeParse(q.range);
  let fromDay: string;
  let toDay = today;
  let kind: RangePreset = preset.success ? preset.data : "30d";
  if (validDay(q.from) && validDay(q.to) && !preset.success) {
    kind = "custom";
    fromDay = String(q.from);
    toDay = String(q.to) > today ? today : String(q.to);
    if (fromDay > toDay) [fromDay, toDay] = [toDay, fromDay];
    if (daysBetween(fromDay, toDay) > 366 * 3) fromDay = addDays(toDay, -366 * 3);
  } else {
    const [y, m] = today.split("-").map(Number) as [number, number];
    const fyStart = m >= 4 ? y : y - 1; // Indian financial year: 1 April to 31 March
    switch (kind) {
      case "7d":
        fromDay = addDays(today, -6);
        break;
      case "90d":
        fromDay = addDays(today, -89);
        break;
      case "this_month":
        fromDay = `${today.slice(0, 7)}-01`;
        break;
      case "last_month": {
        const first = `${today.slice(0, 7)}-01`;
        toDay = addDays(first, -1);
        fromDay = `${toDay.slice(0, 7)}-01`;
        break;
      }
      case "12m":
        fromDay = `${monthOf(y * 12 + m - 1 - 11)}-01`; // this month and the 11 before
        break;
      case "this_fy":
        fromDay = `${fyStart}-04-01`;
        break;
      case "last_fy":
        fromDay = `${fyStart - 1}-04-01`;
        toDay = `${fyStart}-03-31`;
        break;
      default:
        kind = "30d";
        fromDay = addDays(today, -29);
    }
  }
  const len = daysBetween(fromDay, toDay) + 1;
  const prevTo = addDays(fromDay, -1);
  const prevFrom = addDays(prevTo, -(len - 1));
  return {
    preset: kind,
    fromDay,
    toDay,
    from: istStart(fromDay),
    to: istStart(addDays(toDay, 1)),
    label: kind === "custom" ? `${fmtDay(fromDay)} – ${fmtDay(toDay)}` : RANGE_PRESETS[kind],
    previous: { from: istStart(prevFrom), to: istStart(addDays(prevTo, 1)), fromDay: prevFrom, toDay: prevTo },
  };
}

/** The query string for a range (for links and the CSV). */
export const rangeQuery = (r: Pick<RevenueRange, "preset" | "fromDay" | "toDay">) => (r.preset === "custom" ? `from=${r.fromDay}&to=${r.toDay}` : `range=${r.preset}`);

/**
 * Months (YYYY-MM) for the month-on-month chart: the range's months, and always at least the 6 months
 * up to its end. At most 36.
 */
export function rangeMonths(r: Pick<RevenueRange, "fromDay" | "toDay">): string[] {
  const end = r.toDay.slice(0, 7);
  let start = r.fromDay.slice(0, 7);
  const monthIndex = (ym: string) => Number(ym.slice(0, 4)) * 12 + Number(ym.slice(5, 7)) - 1;
  if (monthIndex(end) - monthIndex(start) < 5) start = monthOf(monthIndex(end) - 5);
  if (monthIndex(end) - monthIndex(start) > 35) start = monthOf(monthIndex(end) - 35);
  const out: string[] = [];
  for (let i = monthIndex(start); i <= monthIndex(end); i++) out.push(monthOf(i));
  return out;
}
const monthOf = (i: number) => `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`;

/** What a plan brings in per month (MRR), from its per-charge amount and billing period. */
export function monthlyValue(amount: number, interval: string, intervalCount: number) {
  const n = Math.max(1, intervalCount || 1);
  if (interval === "year") return amount / (12 * n);
  if (interval === "week") return (amount * 52) / (12 * n);
  if (interval === "day") return (amount * 30) / n;
  return amount / n;
}

/** Steps a date by a billing period (calendar months and years; weeks as 7 days). */
export function addPeriod(d: Date, interval: string, count: number) {
  const n = Math.max(1, count || 1);
  if (interval === "week") return new Date(d.getTime() + n * 7 * 86_400_000);
  if (interval === "day") return new Date(d.getTime() + n * 86_400_000);
  const x = new Date(d);
  x.setUTCMonth(x.getUTCMonth() + (interval === "year" ? 12 * n : n));
  return x;
}

export type PlanForecast = {
  amount: number;
  interval: string;
  intervalCount: number;
  /** The next charge (the trial end for a plan still in its trial). */
  nextChargeAt: Date | null;
  /** Instalment plans: charges left (null: until cancelled). */
  chargesLeft: number | null;
  /** Won't renew (cancelled at the period end). */
  ending: boolean;
};

/** Every expected charge of a plan from now up to `until`. */
export function expectedCharges(p: PlanForecast, now: Date, until: Date): Date[] {
  if (p.ending || !p.nextChargeAt || p.amount <= 0) return [];
  const out: Date[] = [];
  let at = p.nextChargeAt < now ? now : p.nextChargeAt;
  let left = p.chargesLeft ?? Infinity;
  while (at < until && left > 0 && out.length < 400) {
    out.push(at);
    left--;
    at = addPeriod(at, p.interval, p.intervalCount);
  }
  return out;
}

/** Expected revenue over the next 30, 60 and 90 days from a set of plans. */
export function expectedRevenue(plans: PlanForecast[], now = new Date()) {
  const horizon = (days: number) => {
    const until = new Date(now.getTime() + days * 86_400_000);
    return plans.reduce((s, p) => s + expectedCharges(p, now, until).length * p.amount, 0);
  };
  return { d30: horizon(30), d60: horizon(60), d90: horizon(90) };
}

/** Percentage change, or null when there's nothing to compare with. */
export const change = (now: number, before: number) => (before ? Math.round(((now - before) / Math.abs(before)) * 100) : null);
