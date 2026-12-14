import { communityEvents, subAccounts, type UserTx } from "@asr/db";
import { and, asc, desc, eq, gte, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { zonedTimeToUtc } from "./availability";
import { deliverMessage } from "./conversations";
import { memberPortalUrl } from "./portal-address";
import { isPermissionDenied, UserFacingError } from "./errors";
import type { TransportFactory } from "./messaging-providers";

// Community events (docs/COMMUNITY.md "Events"): live calls and meet-ups in a community or group, on the portal's
// Calendar tab. The team manages them with "Moderate the community".

type Scope = { agencyId: string; subAccountId: string; userId: string };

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
});
export type CommunityEventInput = z.input<typeof eventInput>;

export type CommunityEvent = typeof communityEvents.$inferSelect;

/** The account's time zone (events are entered and shown on its clock). */
export async function accountTimeZone(tx: UserTx, subAccountId: string) {
  const [row] = await tx.select({ tz: subAccounts.timezone }).from(subAccounts).where(eq(subAccounts.id, subAccountId));
  return row?.tz ?? "Asia/Kolkata";
}

/** A community's events: upcoming (and still running) soonest first, or past ones newest first. */
export async function listCommunityEvents(tx: UserTx, communityId: string, when: "upcoming" | "past" = "upcoming") {
  const end = sql`${communityEvents.startsAt} + make_interval(mins => ${communityEvents.durationMinutes})`;
  return tx
    .select()
    .from(communityEvents)
    .where(and(eq(communityEvents.communityId, communityId), when === "upcoming" ? sql`${end} > now()` : sql`${end} <= now()`))
    .orderBy(when === "upcoming" ? asc(communityEvents.startsAt) : desc(communityEvents.startsAt))
    .limit(when === "upcoming" ? 100 : 30);
}

/** Upcoming events across the account (the community overview page). */
export async function upcomingAccountEvents(tx: UserTx, subAccountId: string, days = 30) {
  return tx
    .select()
    .from(communityEvents)
    .where(and(eq(communityEvents.subAccountId, subAccountId), gte(sql`${communityEvents.startsAt} + make_interval(mins => ${communityEvents.durationMinutes})`, sql`now()`), lt(communityEvents.startsAt, sql`now() + make_interval(days => ${days})`)))
    .orderBy(asc(communityEvents.startsAt))
    .limit(20);
}

/** Adds or updates an event. The start is read on the account's clock. Returns the event id. */
export async function saveCommunityEvent(tx: UserTx, scope: Scope, communityId: string, input: CommunityEventInput) {
  const v = eventInput.parse(input);
  const tz = await accountTimeZone(tx, scope.subAccountId);
  const [ymd, hhmm] = v.startsAt.split("T") as [string, string];
  const startsAt = zonedTimeToUtc(ymd, hhmm, tz);
  if (Number.isNaN(startsAt.getTime())) throw new UserFacingError("Pick the date and time");
  const values = {
    title: v.title,
    description: v.description || null,
    startsAt,
    durationMinutes: v.durationMinutes,
    location: v.location || null,
    ...(v.reminders === undefined ? {} : { reminders: [...new Set(v.reminders)].sort() }),
    ...(v.origin === undefined ? {} : { origin: v.origin }),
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
  starts_at: string;
  duration_minutes: number;
  location: string | null;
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
      const portal = await memberPortalUrl(tx, r.sub_account_id, r.origin ?? process.env.APP_URL ?? "");
      const { subject, body } = eventReminderEmail(r, /^https?:\/\//.test(portal) ? portal : null);
      const [mark] = await tx.execute<{ ok: boolean }>(sql`select app.community_event_mark_reminder(${r.event_id}, ${r.contact_id}, ${r.kind}) as ok`);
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

type CalendarEvent = { id: string; title: string; description: string | null; starts_at: string | Date; duration_minutes: number; location: string | null };

/** A one-event .ics file (Apple Calendar, Outlook, Google). */
export function eventIcs(event: CalendarEvent, organizer: string, url?: string) {
  const start = new Date(event.starts_at);
  const end = new Date(start.getTime() + event.duration_minutes * 60_000);
  const description = [event.description ?? "", url ?? ""].filter(Boolean).join("\n\n");
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    `PRODID:-//${icsText(organizer)}//Community//EN`,
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${event.id}@community`,
    `DTSTAMP:${icsDate(new Date())}`,
    `DTSTART:${icsDate(start)}`,
    `DTEND:${icsDate(end)}`,
    `SUMMARY:${icsText(event.title)}`,
    ...(description ? [`DESCRIPTION:${icsText(description)}`] : []),
    ...(event.location ? [`LOCATION:${icsText(event.location)}`] : []),
    ...(url ? [`URL:${url}`] : []),
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return `${lines.map(fold).join("\r\n")}\r\n`;
}

/** "Add to calendar" → Google Calendar: its new-event page, filled in. */
export function googleCalendarLink(event: CalendarEvent) {
  const start = new Date(event.starts_at);
  const end = new Date(start.getTime() + event.duration_minutes * 60_000);
  const q = new URLSearchParams({ action: "TEMPLATE", text: event.title, dates: `${icsDate(start)}/${icsDate(end)}` });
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
