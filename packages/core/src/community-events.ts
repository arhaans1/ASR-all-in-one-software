import { communityEvents, subAccounts, type UserTx } from "@asr/db";
import { and, eq, getTableColumns, sql } from "drizzle-orm";
import { z } from "zod";
import { zonedTimeToUtc } from "./availability";
import { deliverMessage } from "./conversations";
import { memberPortalUrl, portalOf } from "./portal-address";
import { isPermissionDenied, UserFacingError } from "./errors";
import type { TransportFactory } from "./messaging-providers";

// Community events (docs/COMMUNITY.md "Events"): live calls and meet-ups in a community or group, on the portal's
// Calendar tab. The team manages them with "Moderate the community".

type Scope = { agencyId: string; subAccountId: string; userId: string };

/** How an event repeats (docs/COMMUNITY.md "Repeating events"). */
export const EVENT_REPEATS = ["daily", "weekdays", "weekly", "biweekly", "monthly"] as const;
export type EventRepeat = (typeof EVENT_REPEATS)[number];
export const EVENT_REPEAT_LABELS: Record<EventRepeat, string> = {
  daily: "Every day",
  weekdays: "Every weekday (Monday to Friday)",
  weekly: "Every week",
  biweekly: "Every 2 weeks",
  monthly: "Every month",
};

const eventInput = z.object({
  id: z.uuid().optional(),
  title: z.string().trim().min(1, "Give the event a name").max(200, "Keep the name under 200 characters"),
  description: z.string().trim().max(5000, "Keep the description under 5,000 characters").optional().default(""),
  /** The start as the account's clock shows it: "YYYY-MM-DDTHH:MM" (a datetime-local input). */
  startsAt: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, "Pick the date and time"),
  durationMinutes: z.coerce.number().int().min(5, "At least 5 minutes").max(1440, "At most 24 hours"),
  location: z
    .string()
    .trim()
    .max(500)
    .optional()
    .default("")
    .refine((v) => !/^\s*(javascript|data|vbscript):/i.test(v), "Use a normal link or a place"),
  /** Reminder emails to members: a day before and / or an hour before (docs/COMMUNITY.md "Event reminders"). */
  reminders: z.array(z.enum(["1d", "1h"])).max(2).optional(),
  /** The app's address (scheme and host), for the link in reminder emails. */
  origin: z.string().regex(/^https?:\/\/[^/]+$/).max(200).optional(),
  /** Repeating events (docs/COMMUNITY.md "Repeating events"); null or "" for once. */
  repeat: z.union([z.enum(EVENT_REPEATS), z.literal(""), z.null()]).optional(),
  /** The last day it can fall on, "YYYY-MM-DD" on the account's clock; "" or null for no end. */
  repeatUntil: z.union([z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick the last day"), z.literal(""), z.null()]).optional(),
  /** Days a repeating event skips ("YYYY-MM-DD"). */
  skippedDates: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).max(100, "Skip at most 100 days").optional(),
});
export type CommunityEventInput = z.input<typeof eventInput>;

/** An event as the team sees it, with its next start (a repeating event's next date; null once it's over). */
export type CommunityEvent = typeof communityEvents.$inferSelect & { nextStartsAt: Date | null };

/** The next start of an event that is still running now or starts later (SQL, the account's clock). */
const nextStart = sql<Date | null>`(select min(o.at) from app.event_occurrences(${communityEvents.startsAt}, ${communityEvents.durationMinutes}, ${communityEvents.repeat}, ${communityEvents.repeatUntil}, ${communityEvents.skippedDates}, (select s.timezone from public.sub_accounts s where s.id = ${communityEvents.subAccountId}), now(), greatest(now(), ${communityEvents.startsAt}) + interval '400 days') as o(at))`.mapWith((v) => (v == null ? null : new Date(v)));

/** The account's time zone (events are entered and shown on its clock). */
export async function accountTimeZone(tx: UserTx, subAccountId: string) {
  const [row] = await tx.select({ tz: subAccounts.timezone }).from(subAccounts).where(eq(subAccounts.id, subAccountId));
  return row?.tz ?? "Asia/Kolkata";
}

/**
 * A community's events: upcoming (and still running) by their next start, a repeating event once; or past ones (and
 * repeating events that have ended) newest first.
 */
export async function listCommunityEvents(tx: UserTx, communityId: string, when: "upcoming" | "past" = "upcoming"): Promise<CommunityEvent[]> {
  const rows = await tx
    .select({ ...getTableColumns(communityEvents), nextStartsAt: nextStart })
    .from(communityEvents)
    .where(eq(communityEvents.communityId, communityId));
  return pick(rows, when, when === "upcoming" ? 100 : 30);
}

function pick(rows: CommunityEvent[], when: "upcoming" | "past", limit: number) {
  const upcoming = when === "upcoming";
  return rows
    .filter((e) => (upcoming ? e.nextStartsAt !== null : e.nextStartsAt === null))
    .sort((a, b) => (upcoming ? a.nextStartsAt!.getTime() - b.nextStartsAt!.getTime() : b.startsAt.getTime() - a.startsAt.getTime()))
    .slice(0, limit);
}

/** Upcoming events across the account (the community overview page), by their next start within `days`. */
export async function upcomingAccountEvents(tx: UserTx, subAccountId: string, days = 30): Promise<CommunityEvent[]> {
  const rows = await tx
    .select({ ...getTableColumns(communityEvents), nextStartsAt: nextStart })
    .from(communityEvents)
    .where(and(eq(communityEvents.subAccountId, subAccountId), sql`${communityEvents.startsAt} < now() + make_interval(days => ${days})`));
  const until = Date.now() + days * 86_400_000;
  return pick(rows, "upcoming", 20).filter((e) => e.nextStartsAt!.getTime() < until);
}

/** The next `count` starts of an event within a year, skipped days included and marked (the team's Events tab). */
export async function eventDates(tx: UserTx, eventId: string, count = 6): Promise<{ at: Date; date: string; skipped: boolean }[]> {
  const rows = await tx.execute<{ at: string; date: string; skipped: boolean }>(sql`
    select o.at, to_char(o.at at time zone coalesce(nullif(s.timezone, ''), 'Asia/Kolkata'), 'YYYY-MM-DD') as date,
      to_char(o.at at time zone coalesce(nullif(s.timezone, ''), 'Asia/Kolkata'), 'YYYY-MM-DD')::date = any (ev.skipped_dates) as skipped
    from public.community_events ev
    join public.sub_accounts s on s.id = ev.sub_account_id
    cross join lateral app.event_occurrences(ev.starts_at, ev.duration_minutes, ev.repeat, ev.repeat_until, '{}', s.timezone, now(), greatest(now(), ev.starts_at) + interval '366 days') as o(at)
    where ev.id = ${eventId}
    order by o.at limit ${Math.min(Math.max(count, 1), 50)}`);
  return rows.map((r) => ({ at: new Date(r.at), date: r.date, skipped: r.skipped }));
}

/** Skips one day of a repeating event, or brings it back. */
export async function setEventDateSkipped(tx: UserTx, subAccountId: string, eventId: string, date: string, skipped: boolean) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new UserFacingError("Pick a day");
  try {
    const rows = await tx
      .update(communityEvents)
      .set({
        skippedDates: skipped
          ? sql`(select coalesce(array_agg(distinct d order by d), '{}') from unnest(array_append(${communityEvents.skippedDates}, ${date}::date)) d where d >= current_date - 1)`
          : sql`array_remove(${communityEvents.skippedDates}, ${date}::date)`,
      })
      .where(and(eq(communityEvents.id, eventId), eq(communityEvents.subAccountId, subAccountId), sql`${communityEvents.repeat} is not null`))
      .returning({ id: communityEvents.id });
    if (!rows.length) {
      // Visible and repeating, yet not changed: row-level security (no "Moderate the community").
      const [seen] = await tx.select({ repeat: communityEvents.repeat }).from(communityEvents).where(and(eq(communityEvents.id, eventId), eq(communityEvents.subAccountId, subAccountId)));
      if (seen?.repeat) throw new UserFacingError("You need \"Moderate the community\" to manage events.");
      throw new UserFacingError("That event is gone, or doesn't repeat.");
    }
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("You need \"Moderate the community\" to manage events.");
    if (error instanceof Error && /community_events_skipped_check/.test(error.message)) throw new UserFacingError("Skip at most 100 days");
    throw error;
  }
}

/**
 * How an event repeats, in words: "Every week on Tuesday", "Every month on the 15th", with "until 31 Mar 2027".
 * Null for a one-off event.
 */
export function repeatLabel(e: { repeat: string | null; startsAt: Date | string; repeatUntil?: string | null }, tz: string) {
  if (!e.repeat) return null;
  const zone = safeZone(tz);
  const start = new Date(e.startsAt);
  const weekday = new Intl.DateTimeFormat("en-IN", { weekday: "long", timeZone: zone }).format(start);
  const day = Number(new Intl.DateTimeFormat("en-IN", { day: "numeric", timeZone: zone }).format(start));
  const base =
    e.repeat === "daily" ? "Every day"
    : e.repeat === "weekdays" ? "Every weekday"
    : e.repeat === "weekly" ? `Every week on ${weekday}`
    : e.repeat === "biweekly" ? `Every 2 weeks on ${weekday}`
    : e.repeat === "monthly" ? `Every month on the ${ordinal(day)}`
    : null;
  if (!base) return null;
  if (!e.repeatUntil) return base;
  const until = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${e.repeatUntil}T00:00:00Z`));
  return `${base}, until ${until}`;
}

function ordinal(n: number) {
  const s = n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
  return `${n}${s}`;
}

function safeZone(tz: string) {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return tz;
  } catch {
    return "Asia/Kolkata";
  }
}

/** Adds or updates an event. The start is read on the account's clock. Returns the event id. */
export async function saveCommunityEvent(tx: UserTx, scope: Scope, communityId: string, input: CommunityEventInput) {
  const v = eventInput.parse(input);
  const tz = await accountTimeZone(tx, scope.subAccountId);
  const [ymd, hhmm] = v.startsAt.split("T") as [string, string];
  const startsAt = zonedTimeToUtc(ymd, hhmm, tz);
  if (Number.isNaN(startsAt.getTime())) throw new UserFacingError("Pick the date and time");
  const repeat = v.repeat || null;
  const repeatUntil = repeat ? v.repeatUntil || null : null;
  if (repeatUntil && repeatUntil < ymd) throw new UserFacingError("The last day can't be before the first");
  const values = {
    title: v.title,
    description: v.description || null,
    startsAt,
    durationMinutes: v.durationMinutes,
    location: v.location || null,
    ...(v.reminders === undefined ? {} : { reminders: [...new Set(v.reminders)].sort() }),
    ...(v.origin === undefined ? {} : { origin: v.origin }),
    ...(v.repeat === undefined ? {} : { repeat, repeatUntil }),
    ...(v.repeat !== undefined && !repeat ? { skippedDates: [] } : v.skippedDates === undefined ? {} : { skippedDates: [...new Set(v.skippedDates)].sort() }),
  };
  try {
    if (v.id) {
      const [row] = await tx
        .update(communityEvents)
        .set(values)
        .where(and(eq(communityEvents.id, v.id), eq(communityEvents.subAccountId, scope.subAccountId), eq(communityEvents.communityId, communityId)))
        .returning({ id: communityEvents.id });
      if (!row) throw new UserFacingError("That event is gone.");
      return row.id;
    }
    const [row] = await tx
      .insert(communityEvents)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, communityId, createdBy: scope.userId, ...values })
      .returning({ id: communityEvents.id });
    return row!.id;
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("You need \"Moderate the community\" to manage events.");
    throw error;
  }
}

export async function deleteCommunityEvent(tx: UserTx, subAccountId: string, eventId: string) {
  try {
    const rows = await tx.delete(communityEvents).where(and(eq(communityEvents.id, eventId), eq(communityEvents.subAccountId, subAccountId))).returning({ id: communityEvents.id });
    if (!rows.length) throw new UserFacingError("You need \"Moderate the community\" to manage events.");
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("You need \"Moderate the community\" to manage events.");
    throw error;
  }
}

// ── Student portal ─────────────────────────────────────────────────────────────────────────

export type StudentEvent = {
  id: string;
  community_id: string;
  community_name: string;
  kind: "general" | "group";
  title: string;
  description: string | null;
  /** This date's start (a repeating event is listed once per date). */
  starts_at: string;
  duration_minutes: number;
  location: string | null;
  repeat?: EventRepeat | null;
  repeat_until?: string | null;
  skipped_dates?: string[];
  /** The first start of a repeating event. */
  series_starts_at?: string;
};

/** The member's upcoming events from every space they can open, soonest first, and the account's time zone. Portal only (withService). */
export async function studentEvents(tx: UserTx, subAccountId: string, contactId: string): Promise<{ timezone: string; events: StudentEvent[] }> {
  const [row] = await tx.execute<{ e: { timezone: string | null; events: StudentEvent[] } }>(sql`select app.student_events(${subAccountId}, ${contactId}) as e`);
  return { timezone: row?.e.timezone ?? "Asia/Kolkata", events: row?.e.events ?? [] };
}

// ── Reminder emails (jobs tick) ─────────────────────────────────────────────────────────────

type Runner = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
type DueReminder = {
  event_id: string;
  sub_account_id: string;
  contact_id: string;
  email: string;
  first_name: string | null;
  kind: "1d" | "1h";
  title: string;
  starts_at: string | Date;
  duration_minutes: number;
  location: string | null;
  origin: string | null;
  community_name: string;
  business_name: string;
  timezone: string;
};

function eventWhen(at: string | Date, timezone: string) {
  let zone = timezone;
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
  } catch {
    zone = "Asia/Kolkata";
  }
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-IN", { weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit", hour12: true, timeZone: zone })
      .formatToParts(new Date(at))
      .map((x) => [x.type, x.value]),
  );
  return `${p.weekday}, ${p.day} ${p.month} at ${p.hour}:${p.minute} ${String(p.dayPeriod ?? "").toLowerCase()}`;
}

/** The reminder email for one member (docs/COMMUNITY.md "Event reminders"). */
export function eventReminderEmail(r: Omit<DueReminder, "event_id" | "contact_id" | "email"> & { event_id?: string }, portal: string | null = r.origin ? `${r.origin}/learn/${r.sub_account_id}` : null) {
  const when = eventWhen(r.starts_at, r.timezone);
  const subject = r.kind === "1h" ? `Starting soon: ${r.title}` : `Reminder: ${r.title} is coming up`;
  const where = r.location ? (/^https?:\/\//i.test(r.location) ? `Join here: ${r.location}` : `Where: ${r.location}`) : null;
  // The event on the portal's calendar, with its "Add to calendar" button (docs/COMMUNITY.md "Add to calendar").
  const calendar = portal ? (r.event_id ? `${portal}/calendar?e=${r.event_id}` : `${portal}/calendar`) : null;
  const body = [
    `Hi ${r.first_name?.trim() || "there"},`,
    r.kind === "1h" ? `${r.title} in ${r.community_name} starts within the hour: ${when}.` : `${r.title} in ${r.community_name} is on ${when}.`,
    where,
    calendar ? `Add it to your calendar, or see it on the community calendar: ${calendar}` : null,
    r.business_name,
  ]
    .filter(Boolean)
    .join("\n\n");
  return { subject: subject.slice(0, 200), body };
}

/** Sends due event reminders from the client's own email account; each member gets each reminder once. */
export async function runCommunityEventReminders(run: Runner, deps: { transport?: TransportFactory } = {}) {
  const due = await run((tx) => tx.execute<DueReminder>(sql`select * from app.community_event_reminders_due(200)`));
  let sent = 0;
  for (const r of due) {
    await run(async (tx) => {
      // The portal's own address (docs/COURSES.md "Portal address"); the app's address the event was made on otherwise.
      const portal = await memberPortalUrl(tx, (await portalOf(tx, { eventId: r.event_id })) ?? r.sub_account_id, r.origin ?? process.env.APP_URL ?? "");
      const { subject, body } = eventReminderEmail(r, /^https?:\/\//.test(portal) ? portal : null);
      // Once per start: a repeating event reminds again for its next date.
      const [mark] = await tx.execute<{ ok: boolean }>(sql`select app.community_event_mark_reminder(${r.event_id}, ${r.contact_id}, ${r.kind}, ${new Date(r.starts_at).toISOString()}::timestamptz) as ok`);
      if (!mark?.ok) return;
      const [m] = await tx.execute<{ id: string | null }>(sql`select app.queue_system_email(${r.sub_account_id}, ${r.contact_id}, ${subject}, ${body}) as id`);
      if (m?.id) {
        await deliverMessage(tx, { messageId: m.id, subAccountId: r.sub_account_id, channel: "email", to: r.email, subject, body, portal: true }, deps);
        sent += 1;
      }
    });
  }
  return { due: due.length, sent };
}

// ── Calendar files and links ───────────────────────────────────────────────────────────────

const icsDate = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const icsText = (s: string) => s.replace(/\\/g, "\\\\").replace(/\r?\n/g, "\\n").replace(/([,;])/g, "\\$1");

/** Folds a content line at 75 octets (RFC 5545). */
function fold(line: string) {
  const out: string[] = [];
  let rest = line;
  while (Buffer.byteLength(rest) > 75) {
    let n = 75;
    while (Buffer.byteLength(rest.slice(0, n)) > 75) n--;
    out.push(rest.slice(0, n));
    rest = ` ${rest.slice(n)}`;
  }
  out.push(rest);
  return out.join("\r\n");
}

type CalendarEvent = {
  id: string;
  title: string;
  description: string | null;
  starts_at: string | Date;
  duration_minutes: number;
  location: string | null;
  repeat?: string | null;
  repeat_until?: string | null;
  skipped_dates?: string[];
};

/** Whether a time zone keeps one offset all year (no daylight saving), so UTC times repeat on the same clock time. */
function steadyZone(tz: string, year: number) {
  const offset = (d: Date) => new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "longOffset" }).formatToParts(d).find((p) => p.type === "timeZoneName")?.value;
  return offset(new Date(Date.UTC(year, 0, 15))) === offset(new Date(Date.UTC(year, 6, 15)));
}

/** "20300101T190000": a local clock time for TZID= lines. */
const icsLocal = (value: string) => `${value.replace(/[-:]/g, "")}00`;

/**
 * The RRULE (and EXDATE lines) of a repeating event starting at `start`, or [] (docs/COMMUNITY.md "Repeating events").
 * Times are UTC in zones without daylight saving (India), else wall-clock with the zone's name (TZID).
 */
export function eventRecurrence(event: Pick<CalendarEvent, "repeat" | "repeat_until" | "skipped_dates">, start: Date, tz: string) {
  const rule = { daily: "FREQ=DAILY", weekdays: "FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", weekly: "FREQ=WEEKLY", biweekly: "FREQ=WEEKLY;INTERVAL=2", monthly: "FREQ=MONTHLY" }[event.repeat ?? ""];
  if (!rule) return { rrule: null, exdates: [] as string[], utc: true };
  const zone = safeZone(tz);
  const utc = steadyZone(zone, start.getUTCFullYear());
  const hhmm = eventInputValue(start, zone).slice(11);
  const at = (ymd: string) => (utc ? icsDate(zonedTimeToUtc(ymd, hhmm, zone)) : icsLocal(`${ymd}T${hhmm}`));
  // UNTIL: the end of the last day, in UTC (RFC 5545 asks UTC when DTSTART has a zone).
  const until = event.repeat_until ? `;UNTIL=${icsDate(zonedTimeToUtc(event.repeat_until, "23:59", zone))}` : "";
  const exdates = (event.skipped_dates ?? []).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).map(at);
  return { rrule: `${rule}${until}`, exdates, utc };
}

/** A one-event .ics file (Apple Calendar, Outlook, Google); a repeating event as its series from `starts_at`. */
export function eventIcs(event: CalendarEvent, organizer: string, url?: string, tz = "Asia/Kolkata") {
  const start = new Date(event.starts_at);
  const end = new Date(start.getTime() + event.duration_minutes * 60_000);
  const description = [event.description ?? "", url ?? ""].filter(Boolean).join("\n\n");
  const rec = eventRecurrence(event, start, tz);
  function times() {
    if (!rec.rrule || rec.utc) return [`DTSTART:${icsDate(start)}`, `DTEND:${icsDate(end)}`, ...(rec.rrule ? [`RRULE:${rec.rrule}`] : []), ...rec.exdates.map((d) => `EXDATE:${d}`)];
    const zone = safeZone(tz);
    return [
      `DTSTART;TZID=${zone}:${icsLocal(eventInputValue(start, zone))}`,
      `DTEND;TZID=${zone}:${icsLocal(eventInputValue(end, zone))}`,
      `RRULE:${rec.rrule}`,
      ...rec.exdates.map((d) => `EXDATE;TZID=${zone}:${d}`),
    ];
  }
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    `PRODID:-//${icsText(organizer)}//Community//EN`,
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${event.id}@community`,
    `DTSTAMP:${icsDate(new Date())}`,
    ...times(),
    `SUMMARY:${icsText(event.title)}`,
    ...(description ? [`DESCRIPTION:${icsText(description)}`] : []),
    ...(event.location ? [`LOCATION:${icsText(event.location)}`] : []),
    ...(url ? [`URL:${url}`] : []),
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return `${lines.map(fold).join("\r\n")}\r\n`;
}

/** "Add to calendar" → Google Calendar: its new-event page, filled in; a repeating event with its repeat rule. */
export function googleCalendarLink(event: CalendarEvent, tz = "Asia/Kolkata") {
  const start = new Date(event.starts_at);
  const end = new Date(start.getTime() + event.duration_minutes * 60_000);
  const q = new URLSearchParams({ action: "TEMPLATE", text: event.title, dates: `${icsDate(start)}/${icsDate(end)}` });
  const rec = eventRecurrence(event, start, tz);
  if (rec.rrule) {
    // Google repeats in `ctz`, so the clock time holds across daylight saving.
    q.set("ctz", safeZone(tz));
    q.set("recur", `RRULE:${rec.rrule}`);
  }
  if (event.description) q.set("details", event.description.slice(0, 1500));
  if (event.location) q.set("location", event.location);
  return `https://calendar.google.com/calendar/render?${q}`;
}

/** "Add to calendar" → Outlook: Outlook on the web's new-event page, filled in (docs/COMMUNITY.md "Add to calendar"). */
export function outlookCalendarLink(event: CalendarEvent) {
  const start = new Date(event.starts_at);
  const end = new Date(start.getTime() + event.duration_minutes * 60_000);
  const q = new URLSearchParams({ path: "/calendar/action/compose", rru: "addevent", subject: event.title, startdt: start.toISOString(), enddt: end.toISOString() });
  if (event.description) q.set("body", event.description.slice(0, 1500));
  if (event.location) q.set("location", event.location);
  return `https://outlook.live.com/calendar/0/action/compose?${q}`;
}

/** Whether an event's location is a link members can open. */
export const isEventLink = (location: string | null | undefined) => !!location && /^https?:\/\/\S+$/i.test(location.trim());

/** An instant as a datetime-local value ("YYYY-MM-DDTHH:MM") on a time zone's clock, for edit forms. */
export function eventInputValue(date: Date, tz: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}
