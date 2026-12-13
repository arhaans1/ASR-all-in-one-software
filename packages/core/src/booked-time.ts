/**
 * The booked time on the page after a booking (docs/CALENDARS.md "Booking calendar in a funnel"): the funnel's next step
 * (usually its thank-you page) gets `?asr_booked=<start>-<end>` (Unix seconds) and `asr_bkn=<meeting name>`, and shows
 * the time with Add to calendar links. Only times are trusted from the link; the name is shown as plain text, shortened.
 * Browser-safe (no database).
 */
export const BOOKED_PARAM = "asr_booked";
export const BOOKED_NAME_PARAM = "asr_bkn";

export type BookedTime = { start: Date; end: Date; name: string };

/** `url` with the booked time added (unchanged when it isn't an http(s) link). */
export function withBookedTime(url: string, booked: BookedTime): string {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" && u.protocol !== "http:") return url;
    u.searchParams.set(BOOKED_PARAM, `${Math.floor(booked.start.getTime() / 1000)}-${Math.floor(booked.end.getTime() / 1000)}`);
    const name = booked.name.trim().slice(0, 100);
    if (name) u.searchParams.set(BOOKED_NAME_PARAM, name);
    return u.toString();
  } catch {
    return url;
  }
}

/** The booked time in a page's query string (null when there's none, or it isn't a sensible time). */
export function readBookedTime(search: string | URLSearchParams): BookedTime | null {
  const q = typeof search === "string" ? new URLSearchParams(search) : search;
  const m = /^(\d{9,11})-(\d{9,11})$/.exec(q.get(BOOKED_PARAM) ?? "");
  if (!m) return null;
  const start = new Date(Number(m[1]) * 1000);
  const end = new Date(Number(m[2]) * 1000);
  const minutes = (end.getTime() - start.getTime()) / 60_000;
  if (!(minutes >= 5 && minutes <= 24 * 60)) return null;
  const name = (q.get(BOOKED_NAME_PARAM) ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 100);
  return { start, end, name: name || "Booking" };
}

/** Add to calendar links: Google, Outlook and an .ics file (Apple Calendar and the rest), with a neutral PRODID. */
export function addToCalendarLinks(e: { id: string; name: string; start: Date; end: Date; details?: string; location?: string; url?: string | null }) {
  const f = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const details = e.details ?? "";
  const where = e.location ?? "";
  const google = `https://calendar.google.com/calendar/render?${new URLSearchParams({ action: "TEMPLATE", text: e.name, dates: `${f(e.start)}/${f(e.end)}`, details, location: where })}`;
  const outlook = `https://outlook.live.com/calendar/0/action/compose?${new URLSearchParams({ path: "/calendar/action/compose", rru: "addevent", subject: e.name, startdt: e.start.toISOString(), enddt: e.end.toISOString(), body: details, location: where })}`;
  const esc = (v: string) => v.replace(/\\/g, "\\\\").replace(/;/g, "\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
  const ics = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    // White-label booking pages: no product name in the file.
    "PRODID:-//Calendar//Booking//EN",
    "BEGIN:VEVENT",
    `UID:${e.id}-${f(e.start)}@booking`,
    `DTSTAMP:${f(new Date())}`,
    `DTSTART:${f(e.start)}`,
    `DTEND:${f(e.end)}`,
    `SUMMARY:${esc(e.name)}`,
    ...(details ? [`DESCRIPTION:${esc(details)}`] : []),
    ...(where ? [`LOCATION:${esc(where)}`] : []),
    ...(e.url ? [`URL:${e.url}`] : []),
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
  return { google, outlook, ics: `data:text/calendar;charset=utf-8,${encodeURIComponent(ics)}` };
}
