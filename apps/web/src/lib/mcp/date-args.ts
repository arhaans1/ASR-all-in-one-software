import { isDay, REPORT_PRESETS, resolveDateRange, UserFacingError, type DateRange, type DateRangeQuery } from "@asr/core";
import { z } from "zod";

/**
 * The dates a report tool takes besides `days`, the same as the app's date picker (docs/DATE-RANGES.md): a preset, or
 * a first and a last day (both included), in the client account's time zone.
 */
export const rangeArgs = {
  range: z.enum(REPORT_PRESETS).optional().describe("Instead of days: a preset, e.g. today, yesterday, this_week (from Monday), this_month, last_month"),
  from: z.iso.date().optional().describe("Instead of days: the first day, YYYY-MM-DD (with to; the account's time zone)"),
  to: z.iso.date().optional().describe("The last day, YYYY-MM-DD, included"),
};

/** The dates asked for: the preset, else from and to, else the last `days` days. */
export function argDates(account: { subAccount?: { timezone?: string | null } | null }, q: DateRangeQuery): DateRange {
  checkDays(q);
  return resolveDateRange(q, { tz: account.subAccount?.timezone || "Asia/Kolkata" });
}

/** A clear error instead of quietly showing other dates. */
function checkDays(q: DateRangeQuery) {
  if (q.range || (!q.from && !q.to)) return;
  if (!isDay(q.from) || !isDay(q.to)) throw new UserFacingError("Give both from and to (YYYY-MM-DD).");
  if (q.from > q.to) throw new UserFacingError("from is after to.");
}
