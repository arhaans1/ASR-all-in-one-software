import { webinars } from "@asr/db";
import type { z } from "zod";
import { parseReminderSettings, parseRoomSettings } from "./webinar-interactions";
import { cleanSchedule } from "./webinar-schedule";
import { webinarMoments, type webinarInput } from "./webinars";

type WebinarRow = typeof webinars.$inferSelect;
export type WebinarSettings = Omit<z.input<typeof webinarInput>, "passwordMode" | "password">;

/** A webinar as the editor saves it (updateWebinar's input), so a change to some fields can keep the rest. */
export function webinarSettings(w: WebinarRow): WebinarSettings {
  return {
    title: w.title,
    description: w.description ?? "",
    kind: w.kind === "live" ? "live" : "evergreen",
    status: w.status === "published" ? "published" : "draft",
    videoUrl: w.videoUrl ?? "",
    joinUrl: w.joinUrl ?? "",
    durationMinutes: w.durationMinutes,
    timezone: w.timezone,
    startsAt: w.startsAt ? w.startsAt.toISOString() : null,
    dailyTimes: w.dailyTimes,
    schedule: cleanSchedule(w.schedule),
    room: parseRoomSettings(w.room),
    interactions: webinarMoments(w),
    reminders: parseReminderSettings(w.reminders),
    replayHours: w.replayHours,
    tags: w.tags,
    pitchAtSeconds: w.pitchAtSeconds,
  };
}

/** "2026-12-10T19:00" read as a wall-clock time in `tz` → ISO instant. A value with Z or an offset is taken as is. */
export function zonedLocalToIso(local: string, tz: string) {
  if (/(Z|[+-]\d{2}:?\d{2})$/.test(local)) {
    const t = Date.parse(local);
    return Number.isNaN(t) ? local : new Date(t).toISOString();
  }
  const [d, t] = local.split("T");
  const guess = new Date(`${d}T${(t ?? "00:00").slice(0, 5)}:00Z`);
  if (Number.isNaN(guess.getTime())) return local;
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(guess).map((p) => [p.type, p.value]));
  const asIfUtc = Date.UTC(+parts.year!, +parts.month! - 1, +parts.day!, +parts.hour!, +parts.minute!);
  return new Date(guess.getTime() - (asIfUtc - guess.getTime())).toISOString();
}
