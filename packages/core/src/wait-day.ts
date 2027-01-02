import { addDays, ymdInZone, zonedTimeToUtc } from "./availability";

/** "Wait until event time" steps set to "on the day of" (docs/AUTOMATIONS.md "On the day of"). Browser-safe. */

type DayOfStep = { source: string; ref: string; time: string; timezone: string };

const WRITTEN = /^(\d{4}-\d{2}-\d{2})(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})?)?$/i;

/** The step's time zone, or India time when it isn't a real one. */
function realZone(tz: string): string {
  try {
    new Intl.DateTimeFormat("en-IN", { timeZone: tz });
    return tz || "Asia/Kolkata";
  } catch {
    return "Asia/Kolkata";
  }
}

/**
 * The calendar day (YYYY-MM-DD) a fixed date means on the clock of `timezone`: the day as written when it names no time
 * zone ("2027-03-15"), else the day it is there at that moment. Null when it isn't a date.
 */
export function fixedWaitDay(ref: string, timezone: string): string | null {
  const m = WRITTEN.exec(ref.trim());
  if (!m || addDays(m[1]!, 0) !== m[1]) return null;
  if (!m[2]) return m[1]!;
  const at = new Date(ref.trim());
  return Number.isNaN(at.getTime()) ? null : ymdInZone(at, realZone(timezone));
}

/**
 * When an "on the day of" wait ends. A fixed date: the step's time on that day, whatever time the date itself carries.
 * Anything else is an event with a start (`event`): the step's time that day, or null when it has started by then (no
 * 9:00 reminder for an 8:00 event).
 */
export function dayOfWaitEnds(step: DayOfStep, event: Date | null): Date | null {
  const tz = realZone(step.timezone);
  if (step.source === "date") {
    const day = fixedWaitDay(step.ref, tz);
    return day ? zonedTimeToUtc(day, step.time, tz) : null;
  }
  if (!event) return null;
  const at = zonedTimeToUtc(ymdInZone(event, tz), step.time, tz);
  return at.getTime() < event.getTime() ? at : null;
}
