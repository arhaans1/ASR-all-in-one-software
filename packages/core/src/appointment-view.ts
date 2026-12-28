/**
 * Browser-safe helpers for the Calendars page's Calendar view and Appointment list (docs/CALENDARS.md
 * "Calendar view and appointment list"): reading the filters from the address, the days a month / week /
 * day grid shows, and the colour of each calendar or person. Uses only Intl, so it runs on the server and
 * in the browser alike. Dates are YYYY-MM-DD in the client account's time zone.
 */
import { addDays, ymdInZone, zonedTimeToUtc } from "./availability";
import { datePreset, dayBounds, FILTER_DATE_OPTIONS, resolveDateFilter, type DateOption, type DatePreset } from "./date-range";

export const CALENDAR_VIEWS = ["month", "week", "day"] as const;
export type CalendarView = (typeof CALENDAR_VIEWS)[number];
/** Upcoming (from now), past (until now), every date preset (date-range.ts), any two days, or all. */
export type ListRange = "upcoming" | "past" | "custom" | DatePreset;
export const LIST_RANGE_OPTIONS: DateOption[] = [{ id: "upcoming", label: "Upcoming" }, { id: "past", label: "Past" }, ...FILTER_DATE_OPTIONS];
const listRange = (v: string): ListRange => (v === "past" || v === "custom" ? v : (datePreset(v) ?? "upcoming"));
export const LIST_SORTS = ["start", "created", "contact", "calendar", "status"] as const;
export type ListSort = (typeof LIST_SORTS)[number];
/** Every status an appointment can have, in the order filters show them. */
export const APPOINTMENT_STATUS_LABELS = {
  booked: "Booked",
  pending_payment: "Awaiting payment",
  completed: "Completed",
  no_show: "No-show",
  cancelled: "Cancelled",
} as const;
export type AnyAppointmentStatus = keyof typeof APPOINTMENT_STATUS_LABELS;
export const LIST_PAGE_SIZE = 50;

type Params = Record<string, string | string[] | undefined>;
const one = (p: Params, k: string) => {
  const v = p[k];
  return (Array.isArray(v) ? v[0] : v)?.trim() ?? "";
};
const isUuid = (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
export const isYmd = (v: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};
const pick = <T extends string>(list: readonly T[], v: string, fallback: T): T => ((list as readonly string[]).includes(v) ? (v as T) : fallback);

/** Filters both tabs share: calendars (several), assigned person ("none" = nobody), statuses. */
export type AppointmentFilters = {
  calendarIds: string[];
  /** A person's id, "none" for no one assigned, or "" for anyone. */
  user: string;
  statuses: AnyAppointmentStatus[];
};

function sharedFilters(p: Params): AppointmentFilters {
  const calendarIds = one(p, "cal").split(",").filter(isUuid).slice(0, 50);
  const user = one(p, "user");
  const statuses = one(p, "status")
    .split(",")
    .filter((s): s is AnyAppointmentStatus => s in APPOINTMENT_STATUS_LABELS);
  return { calendarIds, user: user === "none" || isUuid(user) ? user : "", statuses: [...new Set(statuses)] };
}

/**
 * The person filter, kept only for someone the person menu offers: an address with anyone else's id (an old bookmark, an
 * agency admin who hosts nothing here) shows everyone, rather than an empty calendar under a menu that says "Everyone".
 */
export function withKnownPerson<T extends AppointmentFilters>(p: T, users: { userId: string }[]): T {
  return !p.user || p.user === "none" || users.some((u) => u.userId === p.user) ? p : { ...p, user: "" };
}

export type CalendarViewParams = AppointmentFilters & { view: CalendarView; date: string; color: "calendar" | "user" };
export function parseCalendarViewParams(p: Params, tz: string, now = new Date()): CalendarViewParams {
  const date = one(p, "date");
  return {
    ...sharedFilters(p),
    view: pick(CALENDAR_VIEWS, one(p, "view"), "week"),
    date: isYmd(date) ? date : ymdInZone(now, tz),
    color: one(p, "color") === "user" ? "user" : "calendar",
  };
}

export type ListParams = AppointmentFilters & { range: ListRange; from: string; to: string; q: string; sort: ListSort; dir: "asc" | "desc"; page: number };
export function parseListParams(p: Params): ListParams {
  const range = listRange(one(p, "range"));
  const sort = pick(LIST_SORTS, one(p, "sort"), "start");
  // Upcoming reads soonest first; everything else newest first unless asked otherwise.
  const dirParam = one(p, "dir");
  const dir = dirParam === "asc" || dirParam === "desc" ? dirParam : range === "upcoming" && sort === "start" ? "asc" : sort === "contact" || sort === "calendar" ? "asc" : "desc";
  const from = one(p, "from");
  const to = one(p, "to");
  const page = Math.min(Math.max(Number.parseInt(one(p, "page"), 10) || 1, 1), 10_000);
  return { ...sharedFilters(p), range, from: isYmd(from) ? from : "", to: isYmd(to) ? to : "", q: one(p, "q").slice(0, 100), sort, dir, page };
}

/** The instants a list range covers: upcoming from now, past until now, a preset or custom days in `tz`. */
export function listRangeBounds(l: Pick<ListParams, "range" | "from" | "to">, tz: string, now = new Date()): { from?: Date; to?: Date } {
  if (l.range === "upcoming") return { from: now };
  if (l.range === "past") return { to: now };
  const { from, to } = dayBounds(resolveDateFilter(l, { tz, now }), tz);
  return { from, to };
}

const weekdayIndex = (ymd: string) => (new Date(`${ymd}T00:00:00Z`).getUTCDay() + 6) % 7; // Monday = 0

/** The days a grid shows: 6 whole weeks for a month (Monday first), 7 days for a week, 1 for a day. */
export function gridDays(view: CalendarView, date: string): string[] {
  if (view === "day") return [date];
  if (view === "week") {
    const first = addDays(date, -weekdayIndex(date));
    return Array.from({ length: 7 }, (_, i) => addDays(first, i));
  }
  const firstOfMonth = `${date.slice(0, 7)}-01`;
  const first = addDays(firstOfMonth, -weekdayIndex(firstOfMonth));
  return Array.from({ length: 42 }, (_, i) => addDays(first, i));
}

/** The date one step before or after (`delta` = -1 / 1) in the given view. */
export function shiftDate(view: CalendarView, date: string, delta: number): string {
  if (view === "day") return addDays(date, delta);
  if (view === "week") return addDays(date, 7 * delta);
  const [y, m] = date.split("-").map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return d.toISOString().slice(0, 10);
}

/** The instants a grid covers (start of its first day to the start of the day after its last, in `tz`). */
export function gridBounds(view: CalendarView, date: string, tz: string): { from: Date; to: Date; days: string[] } {
  const days = gridDays(view, date);
  return { days, from: zonedTimeToUtc(days[0]!, "00:00", tz), to: zonedTimeToUtc(addDays(days[days.length - 1]!, 1), "00:00", tz) };
}

/** Minutes since midnight of an instant in `tz` (for placing it on a day's timeline). */
export function minutesInZone(d: Date, tz: string): number {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d);
  const get = (t: string) => Number(parts.find((x) => x.type === t)?.value ?? 0);
  return get("hour") * 60 + get("minute");
}

/** The time column's label for an hour of the day (0 = "12 AM", 12 = "12 PM", 23 = "11 PM"). */
export function hourLabel(h: number): string {
  return `${((h + 11) % 12) + 1} ${h < 12 ? "AM" : "PM"}`;
}

/**
 * Where the week / day grid opens (minutes since midnight, the row shown just under the day headers): 8:00, or the
 * first appointment shown when it starts earlier; when today is shown, an hour before now instead (if that's later),
 * so the red line and what's next are in view.
 */
export function gridOpenMinute(starts: number[], nowMinute: number | null): number {
  const base = Math.min(8 * 60, ...starts);
  const target = nowMinute === null ? base : Math.max(base, nowMinute - 60);
  return Math.max(0, Math.min(target, 23 * 60));
}

/**
 * Dragging a booking in the week / day grid: the new start (minutes since midnight) for the pointer `y` pixels below
 * the day column's top, `grab` pixels below where the booking was picked up. Snaps to `step` minutes (15) and keeps the
 * booking inside the day.
 */
export function dropMinute(y: number, grab: number, hourPx: number, durationMinutes: number, step = 15): number {
  const raw = ((y - grab) / hourPx) * 60;
  const snapped = Math.round(raw / step) * step;
  const last = Math.floor((24 * 60 - Math.min(Math.max(durationMinutes, 0), 24 * 60)) / step) * step;
  return Math.max(0, Math.min(snapped, last));
}

/** "HH:MM" (24-hour) for minutes since midnight. */
export function minuteToHhmm(minute: number): string {
  return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
}

/** Colours for calendars or people, readable on white and dark backgrounds. */
export const APPOINTMENT_COLORS = ["#4f46e5", "#0891b2", "#059669", "#d97706", "#db2777", "#7c3aed", "#2563eb", "#dc2626", "#65a30d", "#0d9488", "#c026d3", "#ea580c"];
export const colorAt = (index: number) => (index < 0 ? "#64748b" : APPOINTMENT_COLORS[index % APPOINTMENT_COLORS.length]!);

/** Builds an address keeping the given parameters, dropping empty ones. */
export function withParams(base: string, params: Record<string, string | number | undefined | null>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") q.set(k, String(v));
  const s = q.toString();
  return s ? `${base}?${s}` : base;
}
