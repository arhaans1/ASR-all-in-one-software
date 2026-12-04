/**
 * Browser-safe booking availability: turns weekly hours in a calendar's time zone into concrete
 * slots (date-specific hours replace them on chosen dates), minus busy times (with buffers), the
 * notice period and blocked dates. Uses only Intl,
 * so it runs the same on the server (to validate a booking) and in the visitor's browser.
 */

export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type Weekday = (typeof WEEKDAYS)[number];
export type WeeklyHours = Partial<Record<Weekday, { start: string; end: string }[]>>;
/** Hours for chosen dates (YYYY-MM-DD) that replace the weekly hours on that day; [] = closed all day. */
export type DateHours = Record<string, { start: string; end: string }[]>;

export type AvailabilitySettings = {
  durationMinutes: number;
  slotIntervalMinutes: number;
  bufferMinutes: number;
  minNoticeMinutes: number;
  maxDaysAhead: number;
  timezone: string;
  weeklyHours: WeeklyHours;
  blockedDates: string[];
  /** Date-specific hours: on these dates they replace the weekly hours (every team member gets them). */
  dateHours?: DateHours;
};

export type Busy = { start: Date; end: Date };

const partsCache = new Map<string, Intl.DateTimeFormat>();
function formatter(tz: string) {
  let f = partsCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    partsCache.set(tz, f);
  }
  return f;
}

function zonedParts(date: Date, tz: string) {
  const p = Object.fromEntries(formatter(tz).formatToParts(date).map((x) => [x.type, x.value]));
  return { y: +p.year!, m: +p.month!, d: +p.day!, h: +p.hour! % 24, mi: +p.minute!, s: +p.second! };
}

/** Milliseconds the time zone is ahead of UTC at this instant. */
function offsetMs(date: Date, tz: string) {
  const z = zonedParts(date, tz);
  return Date.UTC(z.y, z.m - 1, z.d, z.h, z.mi, z.s) - Math.floor(date.getTime() / 1000) * 1000;
}

/** The instant when the wall clock in `tz` shows `ymd` `hhmm`. */
export function zonedTimeToUtc(ymd: string, hhmm: string, tz: string): Date {
  const [y, m, d] = ymd.split("-").map(Number) as [number, number, number];
  const [h, mi] = hhmm.split(":").map(Number) as [number, number];
  const guess = Date.UTC(y, m - 1, d, h, mi);
  let t = guess - offsetMs(new Date(guess), tz);
  t = guess - offsetMs(new Date(t), tz); // second pass handles DST changes
  return new Date(t);
}

/** Calendar date (YYYY-MM-DD) of an instant in a time zone. */
export function ymdInZone(date: Date, tz: string): string {
  const z = zonedParts(date, tz);
  return `${z.y}-${String(z.m).padStart(2, "0")}-${String(z.d).padStart(2, "0")}`;
}

export function addDays(ymd: string, days: number): string {
  const [y, m, d] = ymd.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

export function weekdayOf(ymd: string): Weekday {
  const [y, m, d] = ymd.split("-").map(Number) as [number, number, number];
  return WEEKDAYS[(new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7]!;
}

const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  return h * 60 + m;
};
const toHHMM = (mins: number) => `${String(Math.floor(mins / 60)).padStart(2, "0")}:${String(mins % 60).padStart(2, "0")}`;

/** Open slots per day (calendar-zone dates), from today through the booking window. */
export function availableSlots(cal: AvailabilitySettings, busy: Busy[], now = new Date(), days?: number): Map<string, Date[]> {
  const out = new Map<string, Date[]>();
  const earliest = now.getTime() + cal.minNoticeMinutes * 60_000;
  const buffer = cal.bufferMinutes * 60_000;
  const blocked = new Set(cal.blockedDates);
  const today = ymdInZone(now, cal.timezone);
  const span = Math.min(days ?? cal.maxDaysAhead, cal.maxDaysAhead);
  for (let i = 0; i <= span; i++) {
    const ymd = addDays(today, i);
    if (blocked.has(ymd)) continue;
    const ranges = cal.dateHours?.[ymd] ?? cal.weeklyHours[weekdayOf(ymd)] ?? [];
    const slots: Date[] = [];
    for (const r of ranges) {
      const end = toMinutes(r.end);
      for (let t = toMinutes(r.start); t + cal.durationMinutes <= end; t += cal.slotIntervalMinutes) {
        const start = zonedTimeToUtc(ymd, toHHMM(t), cal.timezone);
        if (start.getTime() < earliest) continue;
        const stop = start.getTime() + cal.durationMinutes * 60_000;
        const clash = busy.some((b) => b.start.getTime() - buffer < stop && b.end.getTime() + buffer > start.getTime());
        if (!clash) slots.push(start);
      }
    }
    if (slots.length) out.set(ymd, slots.sort((a, b) => a.getTime() - b.getTime()));
  }
  return out;
}

export function isSlotOpen(cal: AvailabilitySettings, busy: Busy[], start: Date, now = new Date()): boolean {
  const day = availableSlots(cal, busy, now).get(ymdInZone(start, cal.timezone)) ?? [];
  return day.some((s) => s.getTime() === start.getTime());
}

export const DEFAULT_WEEKLY_HOURS: WeeklyHours = {
  mon: [{ start: "10:00", end: "18:00" }],
  tue: [{ start: "10:00", end: "18:00" }],
  wed: [{ start: "10:00", end: "18:00" }],
  thu: [{ start: "10:00", end: "18:00" }],
  fri: [{ start: "10:00", end: "18:00" }],
  sat: [{ start: "10:00", end: "14:00" }],
};

// ── Round-robin team calendars ──────────────────────────────────────────────────────────

/** One member of a team calendar: their hours (the calendar's unless they have their own) and busy times. */
export type TeamMember = { id: string; weeklyHours: WeeklyHours; busy: Busy[] };

/** Members free at `start` (their hours, their bookings and the calendar-wide busy times). */
export function membersFreeAt(cal: AvailabilitySettings, members: TeamMember[], sharedBusy: Busy[], start: Date, now = new Date()): string[] {
  return members.filter((m) => isSlotOpen({ ...cal, weeklyHours: m.weeklyHours }, [...sharedBusy, ...m.busy], start, now)).map((m) => m.id);
}

/** Open slots on a team calendar: a time is open when at least one member is free then. */
export function teamAvailableSlots(cal: AvailabilitySettings, members: TeamMember[], sharedBusy: Busy[], now = new Date(), days?: number): Map<string, Date[]> {
  const out = new Map<string, Map<number, Date>>();
  for (const m of members) {
    for (const [ymd, slots] of availableSlots({ ...cal, weeklyHours: m.weeklyHours }, [...sharedBusy, ...m.busy], now, days)) {
      const day = out.get(ymd) ?? new Map<number, Date>();
      for (const s of slots) day.set(s.getTime(), s);
      out.set(ymd, day);
    }
  }
  return new Map(
    [...out.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([ymd, day]) => [ymd, [...day.values()].sort((a, b) => a.getTime() - b.getTime())]),
  );
}
