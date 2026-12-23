import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { datePreset, daysBetween, isDay, MAX_REPORT_DAYS, type DayPreset } from "./date-range";

/**
 * The days a report covers: the last N calendar days (today included), or a first and last day, both included
 * (resolveDateRange in date-range.ts). Days are the account's own, in its time zone.
 */
export type ReportRange = number | { fromDay: string; toDay: string };

/** How many days a range has. */
export function rangeDays(r: ReportRange): number {
  if (typeof r === "number") return Math.min(Math.max(Math.round(r) || 30, 1), MAX_REPORT_DAYS);
  if (!isDay(r.fromDay) || !isDay(r.toDay) || r.toDay < r.fromDay) throw new RangeError("A report's range needs a first and a last day.");
  return Math.min(daysBetween(r.fromDay, r.toDay) + 1, MAX_REPORT_DAYS);
}

/**
 * The SQL pieces of a report's window: the account's time zone, the first and last day, the instants they start
 * (`since`) and end (`until`, not included), and the start of the same number of days just before (`prevSince`).
 */
export function reportWindow(subAccountId: string, range: ReportRange) {
  const days = rangeDays(range);
  const tz = sql`coalesce((select nullif(timezone, '') from public.sub_accounts where id = ${subAccountId}), 'Asia/Kolkata')`;
  const lastDay = typeof range === "number" ? sql`(now() at time zone ${tz})::date` : sql`${range.toDay}::date`;
  const firstDay = sql`(${lastDay} - ${days - 1}::int)`;
  const since = sql`(${firstDay}::timestamp at time zone ${tz})`;
  const until = sql`((${lastDay} + 1)::timestamp at time zone ${tz})`;
  const prevSince = sql`((${firstDay} - ${days}::int)::timestamp at time zone ${tz})`;
  return { days, tz, firstDay, lastDay, since, until, prevSince };
}

/**
 * A preset's first and last day in SQL, for filters that run without knowing the account's time zone (contact lists,
 * smart lists in broadcasts): the same days as presetDays in date-range.ts (test/date-range-sql.test.ts checks it).
 */
function presetDaysSql(preset: DayPreset, today: SQL): { firstDay: SQL; lastDay: SQL } {
  const month = sql`date_trunc('month', ${today}::timestamp)`;
  // The financial year starts in April: 3 months earlier it's the calendar year.
  const fy = sql`(date_trunc('year', ${today}::timestamp - interval '3 months') + interval '3 months')`;
  switch (preset) {
    case "today":
      return { firstDay: today, lastDay: today };
    case "yesterday":
      return { firstDay: sql`(${today} - 1)`, lastDay: sql`(${today} - 1)` };
    case "this_week":
      return { firstDay: sql`date_trunc('week', ${today}::timestamp)::date`, lastDay: today }; // Postgres weeks start on Monday
    case "this_month":
      return { firstDay: sql`${month}::date`, lastDay: today };
    case "last_month":
      return { firstDay: sql`(${month} - interval '1 month')::date`, lastDay: sql`(${month}::date - 1)` };
    case "12m":
      return { firstDay: sql`(${month} - interval '11 months')::date`, lastDay: today };
    case "this_fy":
      return { firstDay: sql`${fy}::date`, lastDay: today };
    case "last_fy":
      return { firstDay: sql`(${fy} - interval '1 year')::date`, lastDay: sql`(${fy}::date - 1)` };
    default:
      return { firstDay: sql`(${today} - ${Number.parseInt(preset, 10) - 1}::int)`, lastDay: today };
  }
}

/**
 * A date filter in SQL, days in the account's own time zone: a preset, or from / to (both included, either may be
 * open). `firstDay` / `lastDay` are dates, `since` / `until` (not included) the instants; missing on an open side.
 */
export function dateFilterSql(subAccountId: string, v: { range?: string | null; from?: string | null; to?: string | null }, now: SQL = sql`now()`): { tz: SQL; firstDay?: SQL; lastDay?: SQL; since?: SQL; until?: SQL } {
  const tz = sql`coalesce((select nullif(timezone, '') from public.sub_accounts where id = ${subAccountId}), 'Asia/Kolkata')`;
  const preset = datePreset(v.range);
  if (preset === "all") return { tz };
  let from = isDay(v.from) ? v.from : null;
  let to = isDay(v.to) ? v.to : null;
  if (from && to && from > to) [from, to] = [to, from];
  const days = preset ? presetDaysSql(preset, sql`(${now} at time zone ${tz})::date`) : { firstDay: from ? sql`${from}::date` : undefined, lastDay: to ? sql`${to}::date` : undefined };
  return {
    tz,
    ...(days.firstDay ? { firstDay: days.firstDay, since: sql`(${days.firstDay}::timestamp at time zone ${tz})` } : {}),
    ...(days.lastDay ? { lastDay: days.lastDay, until: sql`((${days.lastDay} + 1)::timestamp at time zone ${tz})` } : {}),
  };
}

/** The filter as conditions on a timestamp column (none for any time). */
export function dateFilterWhere(subAccountId: string, column: SQLWrapper, v: { range?: string | null; from?: string | null; to?: string | null } | undefined): SQL[] {
  if (!v) return [];
  const { since, until } = dateFilterSql(subAccountId, v);
  return [...(since ? [sql`${column} >= ${since}`] : []), ...(until ? [sql`${column} < ${until}`] : [])];
}
