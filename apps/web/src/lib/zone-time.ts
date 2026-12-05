/** The list's time: in the account's time zone (the server runs in UTC), a time today and a date before. */
export function listTime(d: Date, timeZone: string, now = new Date()) {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  const sameDay = day.format(now) === day.format(d);
  return new Intl.DateTimeFormat("en-IN", sameDay ? { timeZone, hour: "numeric", minute: "2-digit" } : { timeZone, day: "numeric", month: "short" }).format(d);
}
