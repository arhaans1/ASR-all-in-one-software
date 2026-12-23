import { addDays, WEEKDAYS, weekdayOf, ymdInZone, zonedTimeToUtc } from "./availability";

/**
 * The one place date ranges are worked out (docs/DATE-RANGES.md): the presets every date filter and report offers, a
 * custom from / to, and the days and instants they stand for in the account's own time zone. Browser-safe, so the
 * picker, the pages, the CSV exports and the MCP tools all read a range the same way.
 *
 * In the address: `?range=7d`, or `?range=custom&from=2026-12-01&to=2026-12-15` (both days included). Older links keep
 * working: `?days=7`, `?range=7` / `last_7d`, and a bare `?from=&to=`.
 *
 *  - Today and the end of every "Last N days" are the account's today: "Last 7 days" is today and the 6 days before.
 *  - A week starts on Monday ("This week" is Monday to today), a month on its 1st.
 *  - The Indian financial year runs from 1 April to 31 March.
 */
export const DATE_PRESETS = {
  all: "Any time",
  today: "Today",
  yesterday: "Yesterday",
  this_week: "This week",
  "7d": "Last 7 days",
  "14d": "Last 14 days",
  this_month: "This month",
  last_month: "Last month",
  "30d": "Last 30 days",
  "90d": "Last 90 days",
  "365d": "Last year (365 days)",
  "12m": "Last 12 months",
  this_fy: "This financial year",
  last_fy: "Last financial year",
} as const;
export type DatePreset = keyof typeof DATE_PRESETS;
/** A preset with days of its own ("Any time" has none). */
export type DayPreset = Exclude<DatePreset, "all">;
export type DateOption = { id: string; label: string };

const options = (ids: readonly DatePreset[]): DateOption[] => ids.map((id) => ({ id, label: DATE_PRESETS[id] }));
/** Every filter's and report's basic presets, in the order they're shown. */
export const REPORT_PRESETS = ["today", "yesterday", "this_week", "7d", "this_month", "last_month", "30d", "90d", "365d"] as const satisfies readonly DayPreset[];
export const isReportPreset = (v: unknown): v is (typeof REPORT_PRESETS)[number] => (REPORT_PRESETS as readonly unknown[]).includes(v);
/** What reports offer (a report always has a range). */
export const REPORT_DATE_OPTIONS = options(REPORT_PRESETS);
/** What filter bars offer: the same, after "Any time". */
export const FILTER_DATE_OPTIONS = options(["all", ...REPORT_PRESETS]);
/** What revenue reports offer: the same, with 12 calendar months and the financial years. */
export const REVENUE_PRESETS = ["today", "yesterday", "this_week", "7d", "this_month", "last_month", "30d", "90d", "12m", "this_fy", "last_fy"] as const satisfies readonly DayPreset[];
export const REVENUE_DATE_OPTIONS = options(REVENUE_PRESETS);

/** A range as it's kept in an address, a form or a saved filter. */
export type DateRangeValue = { range?: string; from?: string; to?: string };
/** What a page's query can hold; `days` is the older way ("?days=30"). */
export type DateRangeQuery = { range?: unknown; from?: unknown; to?: unknown; days?: unknown };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
/** A real calendar date as YYYY-MM-DD (not 2026-02-30). */
export const isDay = (v: unknown): v is string => {
  if (typeof v !== "string" || !DAY.test(v)) return false;
  const t = Date.parse(`${v}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().startsWith(v);
};
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

const ALIASES: Record<string, DatePreset> = { any: "all", any_time: "all", all_time: "all", maximum: "all", last_year: "365d", "1y": "365d" };
/** A preset from what an address or a saved filter says, old spellings included ("7", "7d", "last_7d"); else null. */
export function datePreset(v: unknown): DatePreset | null {
  const s = typeof v === "number" ? String(v) : typeof v === "string" ? v.trim().toLowerCase() : "";
  if (!s) return null;
  if (Object.hasOwn(DATE_PRESETS, s)) return s as DatePreset;
  if (Object.hasOwn(ALIASES, s)) return ALIASES[s]!;
  const n = /^(?:last_)?(7|14|30|90|365)d?$/.exec(s)?.[1];
  return n ? (`${n}d` as DatePreset) : null;
}

const monthStart = (day: string) => `${day.slice(0, 7)}-01`;
const monthsBefore = (day: string, n: number) => {
  const i = Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1 - n;
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}-01`;
};

/**
 * A preset's first and last day (both included), from what today is in the account's time zone. `lastNDaysEnd`
 * "yesterday" is for ad and analytics reports, where "Last 7 days" leaves today out, as Ads Manager and Google do.
 */
export function presetDays(preset: DayPreset, today: string, opts: { lastNDaysEnd?: "today" | "yesterday" } = {}): { fromDay: string; toDay: string } {
  const lastN = (n: number) => {
    const toDay = opts.lastNDaysEnd === "yesterday" ? addDays(today, -1) : today;
    return { fromDay: addDays(toDay, -(n - 1)), toDay };
  };
  switch (preset) {
    case "today":
      return { fromDay: today, toDay: today };
    case "yesterday":
      return { fromDay: addDays(today, -1), toDay: addDays(today, -1) };
    case "this_week":
      return { fromDay: addDays(today, -WEEKDAYS.indexOf(weekdayOf(today))), toDay: today };
    case "this_month":
      return { fromDay: monthStart(today), toDay: today };
    case "last_month": {
      const toDay = addDays(monthStart(today), -1);
      return { fromDay: monthStart(toDay), toDay };
    }
    case "12m":
      return { fromDay: monthsBefore(today, 11), toDay: today }; // this month and the 11 before
    case "this_fy":
    case "last_fy": {
      const y = Number(today.slice(0, 4)) - (Number(today.slice(5, 7)) >= 4 ? 0 : 1);
      return preset === "this_fy" ? { fromDay: `${y}-04-01`, toDay: today } : { fromDay: `${y - 1}-04-01`, toDay: `${y}-03-31` };
    }
    default:
      return lastN(Number.parseInt(preset, 10));
  }
}

const LABEL = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const SHORT = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
const at = (day: string) => new Date(`${day}T00:00:00Z`);
/** "1 Dec – 15 Dec 2026", "15 Dec 2026", "From 1 Dec 2026", "Until 15 Dec 2026". */
export function daysLabel(from?: string, to?: string): string {
  if (from && to) {
    if (from === to) return LABEL.format(at(from));
    return `${(from.slice(0, 4) === to.slice(0, 4) ? SHORT : LABEL).format(at(from))} – ${LABEL.format(at(to))}`;
  }
  if (from) return `From ${LABEL.format(at(from))}`;
  return to ? `Until ${LABEL.format(at(to))}` : "";
}

export type DateFilter = {
  preset: DatePreset | "custom";
  /** First and last day (YYYY-MM-DD, both included); left out on a side with no limit. */
  from?: string;
  to?: string;
  label: string;
};

/** Reads a filter bar's dates: a preset, or any two days (one side may be open, and dates may be in the future). */
export function resolveDateFilter(q: DateRangeQuery, opts: { tz: string; now?: Date; fallback?: DatePreset }): DateFilter {
  let preset = datePreset(q.range);
  if (!preset) {
    let from = isDay(q.from) ? q.from : undefined;
    let to = isDay(q.to) ? q.to : undefined;
    if (from && to && from > to) [from, to] = [to, from];
    if (from || to) return { preset: "custom", ...(from ? { from } : {}), ...(to ? { to } : {}), label: daysLabel(from, to) };
    preset = datePreset(q.days) ?? opts.fallback ?? "all";
  }
  if (preset === "all") return { preset, label: DATE_PRESETS.all };
  const d = presetDays(preset, todayIn(opts.tz, opts.now));
  return { preset, from: d.fromDay, to: d.toDay, label: DATE_PRESETS[preset] };
}

/** Today's date (YYYY-MM-DD) in a time zone; India's when the zone isn't one the runtime knows. */
export function todayIn(tz: string, now = new Date()): string {
  return ymdInZone(now, safeZone(tz));
}
function safeZone(tz: string): string {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz || "Asia/Kolkata";
  } catch {
    return "Asia/Kolkata";
  }
}

/** The instant a day starts, and the instant the last day ends (the next day's start, not included). */
export function dayBounds(days: { from?: string; to?: string }, tz: string): { from?: Date; to?: Date } {
  const zone = safeZone(tz);
  return {
    ...(days.from ? { from: zonedTimeToUtc(days.from, "00:00", zone) } : {}),
    ...(days.to ? { to: zonedTimeToUtc(addDays(days.to, 1), "00:00", zone) } : {}),
  };
}

export type DateRange = {
  preset: DayPreset | "custom";
  /** First and last day (YYYY-MM-DD in the account's time zone), both included. */
  fromDay: string;
  toDay: string;
  /** The start of the first day and the end (exclusive) of the last one. */
  from: Date;
  to: Date;
  /** How many days that is. */
  days: number;
  label: string;
  /** The same number of days just before, for "compared with the previous period". */
  previous: { from: Date; to: Date; fromDay: string; toDay: string };
};

/** Reports read at most this many days (3 years). */
export const MAX_REPORT_DAYS = 366 * 3 + 1;

/**
 * Reads a report's range. Always a closed one: with nothing usable in the address it's `fallback` (the last 30 days).
 * A custom range can't end in the future, and a very long one keeps its last 3 years.
 */
export function resolveDateRange(q: DateRangeQuery, opts: { tz: string; now?: Date; fallback?: DayPreset; allow?: readonly DayPreset[] }): DateRange {
  const today = todayIn(opts.tz, opts.now);
  const usable = (v: unknown): DayPreset | null => {
    const p = datePreset(v);
    return p && p !== "all" && (!opts.allow || opts.allow.includes(p)) ? p : null;
  };
  let preset: DayPreset | "custom" = usable(q.range) ?? "custom";
  let fromDay = "";
  let toDay = "";
  if (preset === "custom") {
    if (isDay(q.from) && isDay(q.to)) {
      [fromDay, toDay] = q.from <= q.to ? [q.from, q.to] : [q.to, q.from];
      if (toDay > today) toDay = today;
      if (fromDay > toDay) fromDay = toDay;
      if (daysBetween(fromDay, toDay) + 1 > MAX_REPORT_DAYS) fromDay = addDays(toDay, -(MAX_REPORT_DAYS - 1));
    } else preset = usable(q.days) ?? opts.fallback ?? "30d";
  }
  if (preset !== "custom") ({ fromDay, toDay } = presetDays(preset, today));
  const days = daysBetween(fromDay, toDay) + 1;
  const before = { fromDay: addDays(fromDay, -days), toDay: addDays(fromDay, -1) };
  const bounds = (a: string, b: string) => dayBounds({ from: a, to: b }, opts.tz) as { from: Date; to: Date };
  return {
    preset,
    fromDay,
    toDay,
    ...bounds(fromDay, toDay),
    days,
    label: preset === "custom" ? daysLabel(fromDay, toDay) : DATE_PRESETS[preset],
    previous: { ...bounds(before.fromDay, before.toDay), ...before },
  };
}

/** A resolved range or filter as the picker and addresses keep it. */
export function dateRangeValue(r: DateRange | DateFilter): DateRangeValue {
  if (r.preset !== "custom") return r.preset === "all" ? {} : { range: r.preset };
  const [from, to] = "fromDay" in r ? [r.fromDay, r.toDay] : [r.from, r.to];
  return { range: "custom", ...(from ? { from } : {}), ...(to ? { to } : {}) };
}

/** The same as query text ("range=7d", "range=custom&from=…&to=…"; "" for any time), for links and CSV downloads. */
export const dateRangeQuery = (r: DateRange | DateFilter): string => new URLSearchParams(dateRangeValue(r) as Record<string, string>).toString();

/** The same with a preset's own days too, for the picker (its tooltip, and where its custom dates start from). */
export function pickedDates(r: DateRange | DateFilter): DateRangeValue {
  const [from, to] = "fromDay" in r ? [r.fromDay, r.toDay] : [r.from, r.to];
  return { ...(r.preset === "all" ? {} : { range: r.preset }), ...(from ? { from } : {}), ...(to ? { to } : {}) };
}

/** For a download's file name: "30d", "this_month", "2026-12-01-to-2026-12-15". */
export const dateRangeSlug = (r: DateRange): string => (r.preset === "custom" ? `${r.fromDay}-to-${r.toDay}` : r.preset);

/**
 * How many days up to today a range is ("today" 1, "30d" 30), or null when it isn't one. Reports count those back from
 * the database's own today, so they needn't wait for the account's time zone.
 */
export function daysUpToToday(r: Pick<DateRange, "preset">): number | null {
  if (r.preset === "today") return 1;
  return /^\d+d$/.test(r.preset) ? Number.parseInt(r.preset, 10) : null;
}

/** Only the dates of an address: what a list that keeps its own search and sort there must leave as it is. */
export function keepDates(q: URLSearchParams): URLSearchParams {
  const out = new URLSearchParams();
  for (const k of ["range", "from", "to", "days"]) if (q.get(k)) out.set(k, q.get(k)!);
  return out;
}
