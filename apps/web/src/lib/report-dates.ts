import { daysUpToToday, resolveDateRange, type DateRange, type DateRangeQuery, type ReportRange } from "@asr/core";
import { requireSubAccount } from "./session";

/** What a report page's address can say about its dates (docs/DATE-RANGES.md). */
export type DateSearch = { range?: string; from?: string; to?: string; days?: string };

/** The report dates in an address, in the account's own time zone (the last 30 days when it says nothing). */
export async function reportDates(subAccountId: string, q: DateRangeQuery): Promise<DateRange> {
  const ctx = await requireSubAccount(subAccountId);
  return resolveDateRange(q, { tz: ctx.subAccount.timezone || "Asia/Kolkata" });
}

/**
 * Starts a report's load for the dates in its address, like startLoading: `const load = startReport(id, sp, (range) =>
 * asUser(...)); await requireModule(...); const { data, dates } = await load();`. "Last N days" and today are counted
 * back by the database, so they load beside the access check; the other dates wait for the account's time zone, which
 * comes with the same (cached) check.
 */
export function startReport<T>(subAccountId: string, q: DateRangeQuery, load: (range: ReportRange) => Promise<T>): () => Promise<{ data: T; dates: DateRange }> {
  const dates = reportDates(subAccountId, q);
  const n = daysUpToToday(resolveDateRange(q, { tz: "Asia/Kolkata" }));
  const data = n === null ? dates.then((d) => load({ fromDay: d.fromDay, toDay: d.toDay })) : load(n);
  const both = Promise.all([data, dates]).then(([a, b]) => ({ data: a, dates: b }));
  both.catch(() => undefined);
  return () => both;
}
