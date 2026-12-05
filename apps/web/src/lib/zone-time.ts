/** The list's time: in the account's time zone (the server runs in UTC), a time today and a date before. */
export function listTime(d: Date, timeZone: string, now = new Date()) {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  const sameDay = day.format(now) === day.format(d);
  return new Intl.DateTimeFormat("en-IN", sameDay ? { timeZone, hour: "numeric", minute: "2-digit" } : { timeZone, day: "numeric", month: "short" }).format(d);
}

/** Used where there is no account (agency pages) or the account has none set. */
export const DEFAULT_TIME_ZONE = "Asia/Kolkata";

const formats = new Map<string, Intl.DateTimeFormat>();

/** A date and time in the account's time zone (the server runs in UTC, so a bare toLocaleString shows UTC). */
export function zoneTime(d: Date | string | number, timeZone: string | null | undefined, opts: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" }) {
  const tz = timeZone || DEFAULT_TIME_ZONE;
  const key = `${tz}|${JSON.stringify(opts)}`;
  let f = formats.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat("en-IN", { ...opts, timeZone: tz });
    formats.set(key, f);
  }
  return f.format(new Date(d));
}

/** "1 Dec, 4:34 pm": the short form lists use. */
export const SHORT_TIME: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" };
