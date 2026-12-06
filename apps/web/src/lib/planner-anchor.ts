import { istDay } from "@asr/core/revenue-range";

/**
 * The day the social planner opens on: the `date` in the address when it's a real day, else today in India time. Not the
 * server's UTC date, which is still yesterday until 5:30 am in India (on the 1st it opened the month before).
 * Returned at noon UTC, so its UTC date is that day.
 */
export function plannerAnchor(date: string | undefined, now = new Date()): Date {
  if (date && /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(Date.parse(`${date}T12:00:00Z`))) return new Date(`${date}T12:00:00Z`);
  return new Date(`${istDay(now)}T12:00:00Z`);
}
