import { SHORT_TIME, zoneTime } from "./zone-time";

/** The runner stores a Wait's end as "(until 2026-12-05 11:04 UTC)"; show it in the account's time zone. */
export function localizeUntil(detail: string, timeZone: string | null | undefined) {
  return detail.replace(/\(until (\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}) UTC\)/g, (_, day: string, time: string) => `(until ${zoneTime(`${day}T${time}:00Z`, timeZone, SHORT_TIME)})`);
}

/** Ids of "waiting" events that are over: the same contact's run has a newer event (the list is newest first). */
export function finishedWaits(recent: { id: string; kind: string; enrollmentId: string }[]) {
  const later = new Set<string>();
  const done = new Set<string>();
  for (const r of recent) {
    if (r.kind === "waiting" && later.has(r.enrollmentId)) done.add(r.id);
    later.add(r.enrollmentId);
  }
  return done;
}

/** Activity times with seconds, so steps a moment apart can be told apart. */
export const ACTIVITY_TIME: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", second: "2-digit" };
