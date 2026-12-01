import { addDays, ymdInZone, zonedTimeToUtc } from "./availability";

/** Evergreen scheduling options (EverWebinar-style). Times are in the webinar's time zone. */
export type WebinarSchedule = {
  /** Days the daily times run (0 = Sunday … 6 = Saturday). Empty: every day. */
  weekdays?: number[];
  /** One-off sessions, "YYYY-MM-DDTHH:MM". */
  specificDates?: string[];
  /** Days with no sessions, "YYYY-MM-DD". */
  blackoutDates?: string[];
  /** "Just in time": a session starting within minutes, every N minutes. */
  justInTime?: { enabled: boolean; everyMinutes: number };
  /** "Watch now": starts the moment they register. */
  instantWatch?: boolean;
  /** How many upcoming scheduled sessions to offer (default 6). */
  sessionsShown?: number;
};

/** Browser-safe webinar timing: upcoming sessions and what the room should show. */
export type WebinarTiming = {
  kind: string;
  startsAt: string | Date | null;
  dailyTimes: string[];
  timezone: string;
  durationMinutes: number;
  replayHours?: number;
  schedule?: WebinarSchedule | null;
};

export type SessionOption = { at: Date; kind: "instant" | "jit" | "scheduled" };

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const LATE_OK = 10 * 60_000;

export function cleanSchedule(raw: unknown): WebinarSchedule {
  const s = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const arr = (v: unknown) => (Array.isArray(v) ? v : []);
  const every = Number((s.justInTime as { everyMinutes?: unknown } | undefined)?.everyMinutes);
  return {
    weekdays: [...new Set(arr(s.weekdays).map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort(),
    specificDates: [...new Set(arr(s.specificDates).filter((d): d is string => typeof d === "string" && /^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/.test(d)))].sort(),
    blackoutDates: [...new Set(arr(s.blackoutDates).filter((d): d is string => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d)))].sort(),
    justInTime: { enabled: Boolean((s.justInTime as { enabled?: unknown } | undefined)?.enabled), everyMinutes: [5, 10, 15, 20, 30, 60].includes(every) ? every : 15 },
    instantWatch: Boolean(s.instantWatch),
    sessionsShown: Math.min(Math.max(Number(s.sessionsShown) || 6, 1), 20),
  };
}

/** Day of the week (0 = Sunday) of a "YYYY-MM-DD" date. */
const weekday = (ymd: string) => new Date(`${ymd}T12:00:00Z`).getUTCDay();

/** The next "just in time" start: the next multiple of N minutes at least 2 minutes away. */
export function nextJustInTime(everyMinutes: number, now = new Date()): Date {
  const step = everyMinutes * 60_000;
  return new Date(Math.ceil((now.getTime() + 2 * 60_000) / step) * step);
}

/** Scheduled sessions (daily times on chosen weekdays, plus specific dates, minus blackout days). */
export function upcomingSessions(w: WebinarTiming, now = new Date(), count?: number): Date[] {
  if (w.kind === "live") {
    const s = w.startsAt ? new Date(w.startsAt) : null;
    return s && s.getTime() + LATE_OK > now.getTime() ? [s] : [];
  }
  const sched = cleanSchedule(w.schedule);
  const want = count ?? sched.sessionsShown ?? 6;
  const blackout = new Set(sched.blackoutDates);
  const days = new Set(sched.weekdays?.length ? sched.weekdays : [0, 1, 2, 3, 4, 5, 6]);
  const times = [...w.dailyTimes].filter((t) => HHMM.test(t)).sort();
  const out: Date[] = [];
  const today = ymdInZone(now, w.timezone);
  for (let d = 0; d < 62 && out.length < want * 3; d++) {
    const ymd = addDays(today, d);
    if (blackout.has(ymd) || !days.has(weekday(ymd))) continue;
    for (const t of times) {
      const at = zonedTimeToUtc(ymd, t, w.timezone);
      if (at.getTime() + LATE_OK > now.getTime()) out.push(at);
    }
  }
  for (const s of sched.specificDates ?? []) {
    const [ymd, t] = s.split("T") as [string, string];
    if (blackout.has(ymd)) continue;
    const at = zonedTimeToUtc(ymd, t, w.timezone);
    if (at.getTime() + LATE_OK > now.getTime()) out.push(at);
  }
  return [...new Map(out.map((d) => [d.getTime(), d])).values()].sort((a, b) => a.getTime() - b.getTime()).slice(0, want);
}

/** Everything a visitor can pick on the registration page: watch now, just-in-time, then scheduled sessions. */
export function sessionOptions(w: WebinarTiming, now = new Date()): SessionOption[] {
  const out: SessionOption[] = [];
  if (w.kind !== "live") {
    const sched = cleanSchedule(w.schedule);
    if (sched.instantWatch) out.push({ at: new Date(Math.floor(now.getTime() / 1000) * 1000), kind: "instant" });
    if (sched.justInTime?.enabled) out.push({ at: nextJustInTime(sched.justInTime.everyMinutes, now), kind: "jit" });
  }
  for (const at of upcomingSessions(w, now)) if (!out.some((o) => o.at.getTime() === at.getTime())) out.push({ at, kind: "scheduled" });
  return out;
}

/** Whether a session time is one this webinar offers right now. */
export function isValidSession(w: WebinarTiming, sessionAt: Date, now = new Date()) {
  if (w.kind !== "live") {
    const sched = cleanSchedule(w.schedule);
    const diff = sessionAt.getTime() - now.getTime();
    if (sched.instantWatch && diff <= 60_000 && diff >= -5 * 60_000) return true;
    if (sched.justInTime?.enabled) {
      const step = sched.justInTime.everyMinutes * 60_000;
      if (sessionAt.getTime() % step === 0 && diff > -LATE_OK && diff <= step + 3 * 60_000) return true;
    }
  }
  return upcomingSessions(w, now, 60).some((s) => s.getTime() === sessionAt.getTime());
}

export type RoomState = { phase: "waiting"; startsInMs: number } | { phase: "live"; offsetSeconds: number } | { phase: "replay" } | { phase: "ended" };

export function roomState(w: WebinarTiming, sessionAt: Date, now = new Date()): RoomState {
  const offset = now.getTime() - sessionAt.getTime();
  if (offset < 0) return { phase: "waiting", startsInMs: -offset };
  if (offset < w.durationMinutes * 60_000) return { phase: "live", offsetSeconds: Math.floor(offset / 1000) };
  if (offset < w.durationMinutes * 60_000 + (w.replayHours ?? 24) * 3_600_000) return { phase: "replay" };
  return { phase: "ended" };
}
