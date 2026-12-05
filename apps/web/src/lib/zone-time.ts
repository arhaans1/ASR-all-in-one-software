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
