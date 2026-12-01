import { addDays, ymdInZone, zonedTimeToUtc } from "./availability";

/** Browser-safe webinar timing: upcoming sessions and what the room should show. */
export type WebinarTiming = {
  kind: string;
  startsAt: string | Date | null;
  dailyTimes: string[];
  timezone: string;
  durationMinutes: number;
  replayHours?: number;
};

/** Sessions people can register for (evergreen: the next few daily times; joining up to 10 minutes late is fine). */
export function upcomingSessions(w: WebinarTiming, now = new Date(), count = 6): Date[] {
  const lateOk = 10 * 60_000;
  if (w.kind === "live") {
    const s = w.startsAt ? new Date(w.startsAt) : null;
    return s && s.getTime() + lateOk > now.getTime() ? [s] : [];
  }
  const out: Date[] = [];
  const today = ymdInZone(now, w.timezone);
  const times = [...w.dailyTimes].filter((t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t)).sort();
  for (let d = 0; d < 8 && out.length < count; d++) {
    for (const t of times) {
      const at = zonedTimeToUtc(addDays(today, d), t, w.timezone);
      if (at.getTime() + lateOk > now.getTime()) out.push(at);
      if (out.length >= count) break;
    }
  }
  return out;
}

export function isValidSession(w: WebinarTiming, sessionAt: Date, now = new Date()) {
  return upcomingSessions(w, now, 30).some((s) => s.getTime() === sessionAt.getTime());
}

export type RoomState = { phase: "waiting"; startsInMs: number } | { phase: "live"; offsetSeconds: number } | { phase: "replay" } | { phase: "ended" };

export function roomState(w: WebinarTiming, sessionAt: Date, now = new Date()): RoomState {
  const offset = now.getTime() - sessionAt.getTime();
  if (offset < 0) return { phase: "waiting", startsInMs: -offset };
  if (offset < w.durationMinutes * 60_000) return { phase: "live", offsetSeconds: Math.floor(offset / 1000) };
  if (offset < w.durationMinutes * 60_000 + (w.replayHours ?? 24) * 3_600_000) return { phase: "replay" };
  return { phase: "ended" };
}
