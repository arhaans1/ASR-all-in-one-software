/**
 * Browser-safe booking availability: turns weekly hours in a calendar's time zone into concrete
 * slots (date-specific hours replace them on chosen dates), minus busy times (with the gaps before and after), the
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
  /** The gap kept free after each booking (docs/CALENDARS.md "Gaps before and after"). */
  bufferMinutes: number;
  /** The gap kept free before each booking; null or left out = the same as bufferMinutes. */
  bufferBeforeMinutes?: number | null;
  minNoticeMinutes: number;
  maxDaysAhead: number;
  timezone: string;
  weeklyHours: WeeklyHours;
  blockedDates: string[];
  /** Date-specific hours: on these dates they replace the weekly hours (every team member gets them). */
  dateHours?: DateHours;
  /** Group bookings: how many people can book the same time (1 or left out = one booking per time). */
  seatsPerSlot?: number;
  /** Group bookings: seats already taken at each start time (ISO), from countSeats. */
  taken?: Record<string, number>;
  /** Most bookings a day: calendar-zone dates (YYYY-MM-DD) that already have them, so no time is open there. */
  fullDays?: string[];
  /** "Look busy": the share of each day's open times (0 to 50 %) the booking page hides; see lookBusy. */
  lookBusyPercent?: number;
};

export type Busy = { start: Date; end: Date };

/**
 * Lengths to choose from (docs/CALENDARS.md "Lengths to choose from"): every length a visitor can book, shortest
 * first: the calendar's own length and its other lengths.
 */
export function bookingLengths(cal: { durationMinutes: number; durationOptions?: number[] | null }): number[] {
  return [...new Set([cal.durationMinutes, ...(cal.durationOptions ?? [])])].sort((a, b) => a - b);
}

/** The calendar's settings for a booking of `minutes` (its slots, its end): the length the visitor picked. */
export function withLength<T extends { durationMinutes: number }>(cal: T, minutes: number): T {
  return minutes === cal.durationMinutes ? cal : { ...cal, durationMinutes: minutes };
}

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

/**
 * "Wait for a time window": null when `now` is inside the window (on one of `days`, from `from` until `to`, wall
 * clock in `tz`), else when the next window opens. Looks up to a week ahead (null days or hours = never).
 */
export function nextTimeWindow(now: Date, tz: string, days: readonly Weekday[], from: string, to: string): Date | null {
  const today = ymdInZone(now, tz);
  for (let d = 0; d <= 7; d++) {
    const ymd = addDays(today, d);
    if (!days.includes(weekdayOf(ymd))) continue;
    const start = zonedTimeToUtc(ymd, from, tz);
    if (d === 0 && start.getTime() <= now.getTime() && now.getTime() < zonedTimeToUtc(ymd, to, tz).getTime()) return null;
    if (start.getTime() > now.getTime()) return start;
  }
  return null;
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
  const after = cal.bufferMinutes * 60_000;
  const before = (cal.bufferBeforeMinutes ?? cal.bufferMinutes) * 60_000;
  const seats = cal.seatsPerSlot ?? 1;
  const blocked = new Set([...cal.blockedDates, ...(cal.fullDays ?? [])]);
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
        // A group time with seats left: the bookings (and their calendar events) at exactly this time don't block it.
        const taken = seats > 1 ? (cal.taken?.[start.toISOString()] ?? 0) : 0;
        if (seats > 1 && taken >= seats) continue;
        const shared = (b: Busy) => taken > 0 && b.start.getTime() === start.getTime() && b.end.getTime() === stop;
        // Gaps before and after: the time from `before` ahead of the start until `after` past the end must be free.
        const clash = busy.some((b) => !shared(b) && b.start.getTime() < stop + after && b.end.getTime() > start.getTime() - before);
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

/**
 * Group bookings: seats taken at each start time (ISO), from the calendar's own bookings (not connected-calendar
 * busy times). Only bookings of the calendar's current length count as a group time.
 */
export function countSeats(cal: Pick<AvailabilitySettings, "durationMinutes" | "seatsPerSlot">, bookings: Busy[]): Record<string, number> {
  const out: Record<string, number> = {};
  if ((cal.seatsPerSlot ?? 1) <= 1) return out;
  for (const b of bookings) {
    if (b.end.getTime() - b.start.getTime() !== cal.durationMinutes * 60_000) continue;
    const k = b.start.toISOString();
    out[k] = (out[k] ?? 0) + 1;
  }
  return out;
}

/** Group bookings: seats left at a start time (null for a one-booking-per-time calendar). */
export function seatsLeft(cal: Pick<AvailabilitySettings, "seatsPerSlot" | "taken">, start: Date): number | null {
  const seats = cal.seatsPerSlot ?? 1;
  if (seats <= 1) return null;
  return Math.max(0, seats - (cal.taken?.[start.toISOString()] ?? 0));
}

/**
 * Leaves one booking out (when it's being moved), so its time stays open: on a group time with others booked, one
 * seat is given back; otherwise its busy time is dropped.
 */
export function leaveOut<T extends Pick<AvailabilitySettings, "seatsPerSlot" | "taken">>(cal: T, busy: Busy[], own: Busy): { cal: T; busy: Busy[] } {
  const key = own.start.toISOString();
  const n = cal.taken?.[key] ?? 0;
  if ((cal.seatsPerSlot ?? 1) > 1 && n > 1) return { cal: { ...cal, taken: { ...cal.taken, [key]: n - 1 } }, busy };
  const taken = { ...cal.taken };
  delete taken[key];
  return { cal: { ...cal, taken }, busy: busy.filter((b) => !(b.start.getTime() === own.start.getTime() && b.end.getTime() === own.end.getTime())) };
}

/** Most bookings a day: a booking being moved still counts on its own day, so that day isn't full for it. */
export function openOwnDay<T extends Pick<AvailabilitySettings, "fullDays" | "timezone">>(cal: T, own: Date): T {
  if (!cal.fullDays?.length) return cal;
  const day = ymdInZone(own, cal.timezone);
  return { ...cal, fullDays: cal.fullDays.filter((d) => d !== day) };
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

// ── Collective team calendars ───────────────────────────────────────────────────────────

/** Open slots on a collective calendar: a time is open only when every member is free then (all attend). */
export function collectiveAvailableSlots(cal: AvailabilitySettings, members: TeamMember[], sharedBusy: Busy[], now = new Date(), days?: number): Map<string, Date[]> {
  if (!members.length) return new Map();
  // Each member's open times once, then keep the first member's times that everyone else has too.
  const [first, ...rest] = members.map((m) => availableSlots({ ...cal, weeklyHours: m.weeklyHours }, [...sharedBusy, ...m.busy], now, days));
  const others = rest.map((byDay) => new Set([...byDay.values()].flat().map((d) => d.getTime())));
  const out = new Map<string, Date[]>();
  for (const [ymd, slots] of first!) {
    const open = slots.filter((s) => others.every((set) => set.has(s.getTime())));
    if (open.length) out.set(ymd, open);
  }
  return out;
}

/** Whether every member of a collective calendar is free at `start`. */
export function everyoneFreeAt(cal: AvailabilitySettings, members: TeamMember[], sharedBusy: Busy[], start: Date, now = new Date()): boolean {
  return members.length > 0 && membersFreeAt(cal, members, sharedBusy, start, now).length === members.length;
}

// ── What a booking page offers ──────────────────────────────────────────────────────────

/**
 * The open start times a booking page offers, soonest first: a collective calendar's times everyone is free, a team
 * calendar's times any member is free, else the calendar's own. Used by the booking widget and the MCP get_free_slots
 * tool, so both show the same times.
 */
export function bookingPageSlots(cal: AvailabilitySettings & { kind?: string; id?: string }, busy: Busy[], team: TeamMember[], now = new Date()): Date[] {
  const byDay = cal.kind === "collective" ? collectiveAvailableSlots(cal, team, busy, now) : team.length ? teamAvailableSlots(cal, team, busy, now) : availableSlots(cal, busy, now);
  const slots = [...byDay.values()].flat().sort((a, b) => a.getTime() - b.getTime());
  return cal.lookBusyPercent && cal.id && (cal.seatsPerSlot ?? 1) <= 1 ? lookBusy(slots, cal.lookBusyPercent, cal.id, cal.timezone) : slots;
}

/** FNV-1a (32-bit): a stable number for a string, the same in the browser and on the server. */
function stableHash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/**
 * "Look busy" (docs/CALENDARS.md): hides `percent` % of each day's open times (in the calendar's time zone, rounded
 * down), always leaving at least one. Which ones depends only on the calendar (`seed`) and the start time, so a visitor
 * sees the same times on every visit. Display only: a hidden time can still be booked.
 */
export function lookBusy(slots: Date[], percent: number, seed: string, tz: string): Date[] {
  const share = Math.min(50, Math.max(0, Math.floor(percent))) / 100;
  if (!share) return slots;
  const byDay = new Map<string, Date[]>();
  for (const t of slots) {
    const day = ymdInZone(t, tz);
    byDay.set(day, [...(byDay.get(day) ?? []), t]);
  }
  const hidden = new Set<number>();
  for (const day of byDay.values()) {
    const hide = Math.min(Math.floor(day.length * share), day.length - 1);
    const ranked = [...day].sort((a, b) => stableHash(`${seed}|${a.toISOString()}`) - stableHash(`${seed}|${b.toISOString()}`) || a.getTime() - b.getTime());
    for (const t of ranked.slice(0, hide)) hidden.add(t.getTime());
  }
  return slots.filter((t) => !hidden.has(t.getTime()));
}
