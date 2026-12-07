/**
 * A calendar's booking messages (confirmation and reminders by email and/or WhatsApp) and what the
 * visitor's manage link allows. Browser-safe: used by the settings form and the reminder runner.
 * Stored in calendars.notifications; an empty object means everything is off.
 */
import { z } from "zod";

const templateRef = z
  .object({
    name: z.string().trim().max(512),
    language: z.string().trim().max(15),
    params: z.array(z.string().max(1000)).max(20).default([]),
    header: z.string().max(1000).default(""),
    urlButtons: z.array(z.object({ index: z.number().int().min(0).max(9), param: z.string().max(1000) })).max(3).default([]),
  })
  .nullable()
  .default(null);

export const DEFAULT_CONFIRM_SUBJECT = "Booked: {{calendar}} on {{date_time}}";
export const DEFAULT_CONFIRM_BODY = "Hi {{first_name}},\n\nYou're booked for {{calendar}} on {{date_time}}.\n{{location}}\n\nNeed to change it? {{manage_link}}\n\n{{business}}";
export const DEFAULT_REMINDER_SUBJECT = "Reminder: {{calendar}} on {{date_time}}";
export const DEFAULT_REMINDER_BODY = "Hi {{first_name}},\n\nA reminder of your {{calendar}} on {{date_time}}.\n{{location}}\n\nCan't make it? {{manage_link}}\n\n{{business}}";

export const calendarNotifications = z.object({
  /** Send from the client's connected email account. */
  email: z.boolean().default(false),
  /** WhatsApp: off, the QR-linked number (free text) or the official API (approved templates only). */
  whatsapp: z.enum(["off", "qr", "api"]).default("off"),
  confirmation: z.boolean().default(true),
  /** Minutes before the start; up to three reminders. */
  reminders: z.array(z.coerce.number().int().min(15, "Reminders can be 15 minutes before at the earliest").max(20160, "Reminders can be up to 14 days before")).max(3).default([1440, 60]),
  confirmSubject: z.string().trim().max(200).default(DEFAULT_CONFIRM_SUBJECT),
  confirmBody: z.string().trim().max(5000).default(DEFAULT_CONFIRM_BODY),
  reminderSubject: z.string().trim().max(200).default(DEFAULT_REMINDER_SUBJECT),
  reminderBody: z.string().trim().max(5000).default(DEFAULT_REMINDER_BODY),
  confirmTemplate: templateRef,
  reminderTemplate: templateRef,
  allowCancel: z.boolean().default(true),
  allowReschedule: z.boolean().default(true),
  /** Visitors can't cancel or move within this many hours of the start. */
  manageCutoffHours: z.coerce.number().int().min(0).max(168).default(2),
});
export type CalendarNotifications = z.infer<typeof calendarNotifications>;
export type NotificationTemplate = NonNullable<CalendarNotifications["confirmTemplate"]>;

/** Saved settings with defaults filled in (bad or old values fall back to the defaults). */
export function parseNotifications(raw: unknown): CalendarNotifications {
  const r = calendarNotifications.safeParse(raw ?? {});
  if (r.success) return { ...r.data, reminders: [...new Set(r.data.reminders)].sort((a, b) => b - a) };
  return calendarNotifications.parse({});
}

export const notificationsOn = (n: CalendarNotifications) => n.email || n.whatsapp !== "off";

export const BOOKING_MERGE_FIELDS = [
  { tag: "{{first_name}}", label: "First name" },
  { tag: "{{calendar}}", label: "Calendar name" },
  { tag: "{{date_time}}", label: "Date and time" },
  { tag: "{{location}}", label: "Location" },
  { tag: "{{meeting_link}}", label: "Google Meet link" },
  { tag: "{{host_name}}", label: "Who they're meeting" },
  { tag: "{{manage_link}}", label: "Cancel / reschedule link" },
  { tag: "{{business}}", label: "Business name" },
];

export type BookingFields = { first_name: string; calendar: string; date_time: string; location: string; manage_link: string; business: string; meeting_link?: string; host_name?: string };

/** Fills {{field}} (and {{contact.first_name}}) and tidies the blank lines empty fields leave. */
export function fillBooking(text: string, f: BookingFields) {
  const values: Record<string, string> = { meeting_link: "", host_name: "", ...f, "contact.first_name": f.first_name };
  return text
    .replace(/\{\{\s*([a-z_.]+)\s*\}\}/g, (m, k: string) => values[k] ?? m)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** "Mon, 7 Dec 2026, 10:30 am (Asia/Kolkata)" in the calendar's time zone. */
export function formatBookingTime(at: Date | string, timezone: string) {
  const d = new Date(at);
  let zone = timezone;
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
  } catch {
    zone = "Asia/Kolkata";
  }
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-IN", { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true, timeZone: zone })
      .formatToParts(d)
      .map((x) => [x.type, x.value]),
  );
  return `${p.weekday}, ${p.day} ${p.month} ${p.year}, ${p.hour}:${p.minute} ${String(p.dayPeriod ?? "").toLowerCase()} (${zone.replace("_", " ")})`;
}

/** Date and time on their own, for the email details card. */
export function formatBookingParts(at: Date | string, timezone: string) {
  const d = new Date(at);
  let zone = timezone;
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
  } catch {
    zone = "Asia/Kolkata";
  }
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true, timeZone: zone })
      .formatToParts(d)
      .map((x) => [x.type, x.value]),
  );
  const zoneLabel = zone.replaceAll("_", " ");
  return {
    date: `${p.weekday}, ${p.day} ${p.month} ${p.year}`,
    time: `${p.hour}:${p.minute} ${String(p.dayPeriod ?? "").toLowerCase()} (${zoneLabel})`,
  };
}

/** "1 day", "2 hours", "30 minutes" for a reminder offset. */
export function reminderLabel(minutes: number) {
  if (minutes % 1440 === 0) return `${minutes / 1440} day${minutes === 1440 ? "" : "s"}`;
  if (minutes % 60 === 0) return `${minutes / 60} hour${minutes === 60 ? "" : "s"}`;
  return `${minutes} minutes`;
}
