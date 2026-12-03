import { contacts, webinarRegistrations, webinars, webinarWatchSessions, type UserTx } from "@asr/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { verifyRoomToken } from "./webinars";

/**
 * Webinar watch time in our own room (YouTube Live in the app, or the recorded video on our player).
 * The room sends a beat about every 30 seconds while the video plays and the page is visible (and
 * on pause, end and leaving); the database adds them up per viewing session and per registration.
 */

export const WATCH_EVENTS = ["play", "beat", "pause", "end", "leave"] as const;

export const watchBeatInput = z.object({
  token: z.string().min(10).max(200),
  /** The room's own random id for this page load (a rejoin is a new one). */
  sid: z.uuid(),
  event: z.enum(WATCH_EVENTS),
  /** Seconds the video played (page visible) since the last beat. */
  watched: z.coerce.number().min(0).max(600).default(0),
  /** Where the session is: live, seconds since it started; a replay, the video position. */
  position: z.coerce.number().min(0).max(100_000).default(0),
  /** Jumps ahead since the last beat. */
  skips: z.coerce.number().int().min(0).max(100).default(0),
});

/** Records a beat from the room (withService). Unknown or forged links are ignored. */
export async function watchWebinar(tx: UserTx, input: z.input<typeof watchBeatInput>) {
  const d = watchBeatInput.parse(input);
  const id = verifyRoomToken(d.token);
  if (!id) return false;
  await tx.execute(sql`select app.webinar_watch(${id}::uuid, ${d.sid}::uuid, ${d.event}, ${Math.round(d.watched)}::int, ${Math.floor(d.position)}::int, ${d.skips}::int)`);
  return true;
}

/** Runs from the jobs tick: updates watch fields on contacts who stopped watching and fires "left before the pitch". */
export async function finalizeWebinarWatching(run: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>) {
  const [row] = await run((tx) => tx.execute<{ n: number }>(sql`select app.webinar_watch_finalize(200) as n`));
  return row?.n ?? 0;
}

export const WATCH_BUCKETS = [
  { key: "under2", label: "Left in under 2 min" },
  { key: "2to15", label: "2 to 15 min" },
  { key: "15to45", label: "15 to 45 min" },
  { key: "45plus", label: "Over 45 min, left before the pitch" },
  { key: "pitch", label: "Stayed to the pitch" },
  { key: "end", label: "Stayed to the end" },
] as const;
export type WatchBucket = (typeof WATCH_BUCKETS)[number]["key"];

/**
 * Which group an attendee falls in. "Stayed to the end": reached 95% of the session; "stayed to the
 * pitch": reached the pitch moment; otherwise by minutes watched.
 */
export function watchBucket(r: { watchSeconds: number; maxPositionSeconds: number }, durationSeconds: number, pitchSeconds: number | null): WatchBucket {
  if (durationSeconds > 0 && r.maxPositionSeconds >= durationSeconds * 0.95) return "end";
  if (pitchSeconds !== null && r.maxPositionSeconds >= pitchSeconds) return "pitch";
  if (r.watchSeconds < 120) return "under2";
  if (r.watchSeconds < 15 * 60) return "2to15";
  if (r.watchSeconds < 45 * 60) return "15to45";
  return "45plus";
}

/** The pitch moment: the set time, else the first timed offer, else an old-style offer minute. */
export function pitchSecondsFor(w: { pitchAtSeconds: number | null; interactions: unknown; offer: { atMinute: number } | null }): number | null {
  if (w.pitchAtSeconds !== null && w.pitchAtSeconds !== undefined) return w.pitchAtSeconds;
  const offers = (Array.isArray(w.interactions) ? w.interactions : [])
    .filter((i): i is { type: string; at: number } => !!i && typeof i === "object" && (i as { type?: unknown }).type === "offer" && typeof (i as { at?: unknown }).at === "number")
    .map((i) => Math.round(i.at));
  if (offers.length) return Math.min(...offers);
  return w.offer && typeof w.offer.atMinute === "number" ? Math.round(w.offer.atMinute * 60) : null;
}

export type WatchAttendee = {
  registrationId: string;
  contactId: string;
  name: string;
  email: string | null;
  sessionAt: Date;
  watchSeconds: number;
  maxPositionSeconds: number;
  /** Share of the session watched (0-100). */
  percent: number;
  reachedPitch: boolean;
  leftEarly: boolean;
  sessions: number;
  skips: number;
  replay: boolean;
  lastSeenAt: Date | null;
  bucket: WatchBucket;
};

/** Watch time per attendee (anyone who watched at all), groups and totals, for the webinar's Analytics tab and CSV. */
export async function webinarWatchReport(tx: UserTx, subAccountId: string, webinarId: string, limit = 2000) {
  const [w] = await tx
    .select({ durationMinutes: webinars.durationMinutes, pitchAtSeconds: webinars.pitchAtSeconds, interactions: webinars.interactions, offer: webinars.offer })
    .from(webinars)
    .where(and(eq(webinars.subAccountId, subAccountId), eq(webinars.id, webinarId)));
  if (!w) return null;
  const duration = w.durationMinutes * 60;
  const pitch = pitchSecondsFor(w);
  const rows = await tx
    .select({
      registrationId: webinarRegistrations.id,
      contactId: webinarRegistrations.contactId,
      name: sql<string>`coalesce(nullif(trim(concat_ws(' ', ${contacts.firstName}, ${contacts.lastName})), ''), ${contacts.email}, 'Contact')`,
      email: contacts.email,
      sessionAt: webinarRegistrations.sessionAt,
      watchSeconds: webinarRegistrations.watchSeconds,
      maxPositionSeconds: webinarRegistrations.maxOffsetSeconds,
      reachedPitchAt: webinarRegistrations.reachedPitchAt,
      leftEarlyAt: webinarRegistrations.leftEarlyAt,
      replayAt: webinarRegistrations.replayAt,
      lastSeenAt: webinarRegistrations.lastSeenAt,
      sessions: sql<number>`(select count(*)::int from ${webinarWatchSessions} s where s.registration_id = ${webinarRegistrations.id})`,
      skips: sql<number>`(select coalesce(sum(s.skips), 0)::int from ${webinarWatchSessions} s where s.registration_id = ${webinarRegistrations.id})`,
    })
    .from(webinarRegistrations)
    .innerJoin(contacts, eq(contacts.id, webinarRegistrations.contactId))
    .where(and(eq(webinarRegistrations.webinarId, webinarId), sql`(${webinarRegistrations.watchSeconds} > 0 or ${webinarRegistrations.maxOffsetSeconds} > 0)`))
    .orderBy(desc(webinarRegistrations.watchSeconds))
    .limit(limit);
  const attendees: WatchAttendee[] = rows.map((r) => ({
    registrationId: r.registrationId,
    contactId: r.contactId,
    name: r.name,
    email: r.email,
    sessionAt: r.sessionAt,
    watchSeconds: r.watchSeconds,
    maxPositionSeconds: r.maxPositionSeconds,
    percent: duration ? Math.min(100, Math.round((r.watchSeconds / duration) * 100)) : 0,
    reachedPitch: !!r.reachedPitchAt || (pitch !== null && r.maxPositionSeconds >= pitch),
    leftEarly: !!r.leftEarlyAt,
    sessions: Math.max(1, r.sessions),
    skips: r.skips,
    replay: !!r.replayAt,
    lastSeenAt: r.lastSeenAt,
    bucket: watchBucket(r, duration, pitch),
  }));
  const buckets = WATCH_BUCKETS.map((b) => ({ ...b, count: attendees.filter((a) => a.bucket === b.key).length }));
  const total = attendees.length;
  return {
    durationSeconds: duration,
    pitchSeconds: pitch,
    attendees,
    buckets,
    watchers: total,
    reachedPitch: attendees.filter((a) => a.reachedPitch).length,
    reachedPitchRate: total ? Math.round((attendees.filter((a) => a.reachedPitch).length / total) * 100) : null,
    avgPercent: total ? Math.round(attendees.reduce((s, a) => s + a.percent, 0) / total) : 0,
    rejoins: attendees.reduce((s, a) => s + Math.max(0, a.sessions - 1), 0),
  };
}

/** "1:05:09" / "12:30" for a number of seconds. */
export function formatWatchTime(seconds: number) {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}
