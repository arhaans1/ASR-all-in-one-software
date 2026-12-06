import { ymdInZone, zonedTimeToUtc } from "@asr/core/availability";

/** The list's time: in the account's time zone (the server runs in UTC), a time today and a date before. */
export function listTime(d: Date, timeZone: string, now = new Date()) {
  const day = format("en-CA", timeZone, { year: "numeric", month: "2-digit", day: "2-digit" });
  const sameDay = day.format(now) === day.format(d);
  return format("en-IN", timeZone, sameDay ? { hour: "numeric", minute: "2-digit" } : { day: "numeric", month: "short" }).format(d);
}

/** Used where there is no account (agency pages) or the account has none set. */
export const DEFAULT_TIME_ZONE = "Asia/Kolkata";

// Making a formatter costs 30-70 µs and lists format hundreds of times, so each one is made once and reused.
const formats = new Map<string, Intl.DateTimeFormat>();
function format(locale: string, timeZone: string, opts: Intl.DateTimeFormatOptions) {
  const key = `${locale}|${timeZone}|${JSON.stringify(opts)}`;
  let f = formats.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(locale, { ...opts, timeZone });
    if (formats.size > 500) formats.delete(formats.keys().next().value as string);
    formats.set(key, f);
  }
  return f;
}

/** A date and time in the account's time zone (the server runs in UTC, so a bare toLocaleString shows UTC). */
export function zoneTime(d: Date | string | number, timeZone: string | null | undefined, opts: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" }) {
  return format("en-IN", timeZone || DEFAULT_TIME_ZONE, opts).format(new Date(d));
}

/** "1 Dec, 4:34 pm": the short form lists use. */
export const SHORT_TIME: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" };

/** "2026-12-20T19:00" for a datetime-local input: the instant as the account's wall clock shows it. */
export function toLocalInput(iso: string | null | undefined, timeZone: string | null | undefined): string {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return "";
  const tz = timeZone || DEFAULT_TIME_ZONE;
  return `${ymdInZone(d, tz)}T${format("en-GB", tz, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d)}`;
}

/** A datetime-local value read as the account's wall clock (not the browser's), as an ISO instant; "" when empty. */
export function fromLocalInput(value: string, timeZone: string | null | undefined): string {
  const [ymd, hhmm] = value.split("T");
  if (!ymd || !hhmm) return "";
  return zonedTimeToUtc(ymd, hhmm.slice(0, 5), timeZone || DEFAULT_TIME_ZONE).toISOString();
}
