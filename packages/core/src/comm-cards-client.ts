/**
 * Communication Hub Phase B (docs/COMM-HUB.md "Tickets" and "Meetings"): the cards shown under chat messages, their
 * types and pure helpers, safe for the browser. The server's reads and writes are in comm-cards.ts.
 */

import { zonedTimeToUtc } from "./availability";

export const COMM_TICKET_PRIORITIES = ["low", "medium", "high", "urgent"] as const;
export type CommTicketPriority = (typeof COMM_TICKET_PRIORITIES)[number];
export const COMM_TICKET_STATUSES = ["open", "in_progress", "done"] as const;
export type CommTicketStatus = (typeof COMM_TICKET_STATUSES)[number];

export const TICKET_PRIORITY_LABEL: Record<CommTicketPriority, string> = { low: "Low", medium: "Medium", high: "High", urgent: "Urgent" };
export const TICKET_STATUS_LABEL: Record<CommTicketStatus, string> = { open: "Open", in_progress: "In progress", done: "Done" };

/** Old names browsers still report (Chrome says Asia/Calcutta) for zones the database knows by their current name. */
const ZONE_ALIASES: Record<string, string> = {
  "Asia/Calcutta": "Asia/Kolkata",
  "Asia/Katmandu": "Asia/Kathmandu",
  "Asia/Saigon": "Asia/Ho_Chi_Minh",
  "Asia/Rangoon": "Asia/Yangon",
  "Asia/Dacca": "Asia/Dhaka",
  "Asia/Thimbu": "Asia/Thimphu",
  "Europe/Kiev": "Europe/Kyiv",
  "Atlantic/Faeroe": "Atlantic/Faroe",
  "America/Buenos_Aires": "America/Argentina/Buenos_Aires",
  "Pacific/Truk": "Pacific/Chuuk",
  "Pacific/Ponape": "Pacific/Pohnpei",
};
export const canonicalZone = (zone: string) => ZONE_ALIASES[zone] ?? zone;

/** A zone the browser can format in: the given one, else Asia/Kolkata (an unknown name would make Intl throw). */
export function safeZone(zone: string | null | undefined): string {
  const z = canonicalZone(zone || "Asia/Kolkata");
  try {
    new Intl.DateTimeFormat("en-IN", { timeZone: z });
    return z;
  } catch {
    return "Asia/Kolkata";
  }
}

/** The zone's short name at that instant ("IST", "GMT+4"), shown next to times so nobody reads them in their own. */
export function zoneLabel(zone: string, at: Date = new Date()): string {
  const part = new Intl.DateTimeFormat("en-IN", { timeZone: safeZone(zone), timeZoneName: "short" }).formatToParts(at).find((p) => p.type === "timeZoneName");
  return part?.value ?? zone;
}

/** "Fri, 18 Dec, 11:00 am IST": an instant on the account's clock (Communication Hub cards), whatever the viewer's device says. */
export function formatInZone(at: Date | string, zone: string): string {
  const d = new Date(at);
  const tz = safeZone(zone);
  const when = new Intl.DateTimeFormat("en-IN", { timeZone: tz, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(d);
  return `${when} ${zoneLabel(tz, d)}`;
}

/** A datetime-local input's value ("2026-12-18T11:00") for an instant, on the zone's clock. */
export function zonedInputValue(at: Date, zone: string): string {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: safeZone(zone), year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(at)
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/** The instant a datetime-local value means on the zone's clock (null when it isn't one). */
export function fromZonedInput(value: string, zone: string): Date | null {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(value);
  if (!m) return null;
  const d = zonedTimeToUtc(m[1]!, m[2]!, safeZone(zone));
  return Number.isNaN(d.getTime()) ? null : d;
}

/** "#TK-1001". */
export const ticketLabel = (n: number) => `#TK-${n}`;

/** A ticket as the card under its message and the client's ticket list show it. */
export type CommTicketCard = {
  id: string;
  number: number;
  title: string;
  priority: CommTicketPriority;
  status: CommTicketStatus;
  messageId: string | null;
  /** Where the message is now (for "View chat message"). */
  topicId: string | null;
  parentId: string | null;
  projectId: string | null;
  projectName: string | null;
  assigneeId: string | null;
  showToClient: boolean;
  createdAt: string;
};

/** A meeting as its card shows it. */
export type CommMeetingCard = {
  id: string;
  messageId: string | null;
  title: string;
  notes: string;
  startsAt: string;
  endsAt: string;
  timeZone: string;
  agencyGuestIds: string[];
  clientGuestIds: string[];
  wantMeet: boolean;
  meetUrl: string | null;
  calendarLink: string | null;
  inviteStatus: "pending" | "sent" | "no_calendar" | "failed";
  createdBy: string | null;
};

export type CommCards = { tickets: CommTicketCard[]; meetings: CommMeetingCard[] };

/** Where "View chat message" goes: the client's chat in the Client Hub, at the message (in its thread when it's a reply). */
export function ticketMessageHref(agencyId: string, subAccountId: string, t: Pick<CommTicketCard, "messageId" | "topicId" | "parentId">) {
  const p = new URLSearchParams({ c: subAccountId });
  if (t.topicId) p.set("topic", t.topicId);
  if (t.parentId) p.set("thread", t.parentId);
  if (t.messageId) p.set("m", t.messageId);
  return `/agency/${agencyId}/chat?${p.toString()}`;
}

const icsDate = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const icsText = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");

const octets = (s: string) => new TextEncoder().encode(s).length;

/** Folds a content line at 75 octets (RFC 5545 3.1). */
function fold(line: string): string {
  const out: string[] = [];
  let rest = line;
  while (octets(rest) > 75) {
    let n = 75;
    while (octets(rest.slice(0, n)) > 75) n--;
    out.push(rest.slice(0, n));
    rest = ` ${rest.slice(n)}`;
  }
  out.push(rest);
  return out.join("\r\n");
}

/** An .ics file for a meeting (Add to calendar, and the fallback when no calendar of the organiser's is connected). */
export function meetingIcs(m: Pick<CommMeetingCard, "id" | "title" | "notes" | "startsAt" | "endsAt" | "meetUrl">, now = new Date()): string {
  const description = [m.notes, m.meetUrl ? `Join: ${m.meetUrl}` : ""].filter(Boolean).join("\n\n");
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//ASR//Client Hub//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${m.id}@comm-hub`,
    `DTSTAMP:${icsDate(now)}`,
    `DTSTART:${icsDate(new Date(m.startsAt))}`,
    `DTEND:${icsDate(new Date(m.endsAt))}`,
    `SUMMARY:${icsText(m.title)}`,
    ...(description ? [`DESCRIPTION:${icsText(description)}`] : []),
    ...(m.meetUrl ? [`URL:${m.meetUrl}`, `LOCATION:${icsText(m.meetUrl)}`] : []),
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return `${lines.map(fold).join("\r\n")}\r\n`;
}

/** Google Calendar's "add this event" link (no sign-in to ASR needed; the guest adds it to their own calendar). */
export function googleCalendarAddLink(m: Pick<CommMeetingCard, "title" | "notes" | "startsAt" | "endsAt" | "meetUrl" | "timeZone">): string {
  const details = [m.notes, m.meetUrl ? `Join: ${m.meetUrl}` : ""].filter(Boolean).join("\n\n");
  const p = new URLSearchParams({
    action: "TEMPLATE",
    text: m.title,
    dates: `${icsDate(new Date(m.startsAt))}/${icsDate(new Date(m.endsAt))}`,
    ctz: m.timeZone,
    ...(details ? { details } : {}),
    ...(m.meetUrl ? { location: m.meetUrl } : {}),
  });
  return `https://calendar.google.com/calendar/render?${p.toString()}`;
}

/** "Mon, 4 Mar 2030 · 3:30 pm – 4:15 pm IST" on the given zone's clock (the chat shows meetings on the account's). */
export function meetingWhen(m: Pick<CommMeetingCard, "startsAt" | "endsAt" | "timeZone">): string {
  const tz = safeZone(m.timeZone);
  const start = new Date(m.startsAt);
  const day = new Intl.DateTimeFormat("en-IN", { timeZone: tz, weekday: "short", day: "numeric", month: "short", year: "numeric" }).format(start);
  const time = new Intl.DateTimeFormat("en-IN", { timeZone: tz, hour: "numeric", minute: "2-digit" });
  return `${day} · ${time.format(start)} – ${time.format(new Date(m.endsAt))} ${zoneLabel(tz, start)}`;
}
