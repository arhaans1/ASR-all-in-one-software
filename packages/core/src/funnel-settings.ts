import { z } from "zod";
import { ymdInZone, zonedTimeToUtc } from "./availability";
import { autoMetaSettingsSchema } from "./meta-event-schema";

/**
 * Browser-safe funnel basics: the funnel types, the settings every funnel has (event time,
 * links, host, price) and the {{funnel.*}} merge fields made from them.
 */

export const FUNNEL_KINDS = {
  free_webinar: { label: "Free webinar", description: "Registration page, thank-you page with the WhatsApp group, webinar room and replay, offer. Reminders before, follow-ups after." },
  paid_webinar: { label: "Paid webinar", description: "Sales page with a low ticket price (₹19 by default), order bump and VIP upgrade, then the same reminders and follow-ups." },
  long_form_call: { label: "Long-form call booking", description: "Long sales page, application form with qualifying questions, booking page and call reminders." },
  vsl_call: { label: "VSL call booking", description: "Short page with a video sales letter, a button that appears after the video, application and booking." },
  cam: { label: "CAM", description: "Course sales page (₹699 by default), checkout, welcome page, buyer onboarding and an assessment call after module 3." },
  lead_magnet: { label: "Lead magnet", description: "Opt-in page for a free guide or video, delivery page and a 7-day nurture." },
  paid_vsl_call: { label: "Paid VSL call booking", description: "Page with a pop-up form and a small payment (₹99 by default), a locked video that can't be skipped, then a \"Book your call\" button after the minutes you set." },
} as const;
export type FunnelKind = keyof typeof FUNNEL_KINDS;
export const FUNNEL_KIND_KEYS = Object.keys(FUNNEL_KINDS) as FunnelKind[];
export const isFunnelKind = (v: unknown): v is FunnelKind => typeof v === "string" && v in FUNNEL_KINDS;

const link = z
  .string()
  .trim()
  .max(1000)
  .refine((v) => v === "" || /^https?:\/\/[^\s]+$/i.test(v), "Use a full link starting with https://")
  .default("");

export const ROOM_KINDS = { in_app: "Our webinar room (YouTube Live)", zoom: "Zoom link", meet: "Google Meet link" } as const;
export const WHATSAPP_CHANNELS = { qr: "WhatsApp (QR, free text)", api: "WhatsApp official API (approved templates)", none: "No WhatsApp (email only)" } as const;

export const funnelSettingsSchema = z.object({
  /** The event's title in messages and pages (defaults to the funnel name). */
  eventTitle: z.string().trim().max(200).default(""),
  /** ISO date-time (UTC) of the webinar / launch; "" when not set yet. */
  eventStart: z
    .string()
    .trim()
    .max(40)
    .refine((v) => v === "" || !Number.isNaN(Date.parse(v)), "Pick a date and time")
    .default(""),
  timezone: z.string().trim().max(60).default("Asia/Kolkata"),
  durationMinutes: z.coerce.number().int().min(5).max(600).default(60),
  room: z.enum(["in_app", "zoom", "meet"]).default("in_app"),
  /** Zoom or Meet link (room "zoom" / "meet"). */
  joinLink: link,
  replayLink: link,
  whatsappGroupLink: link,
  hostName: z.string().trim().max(120).default(""),
  offerLink: link,
  offerProductId: z.string().trim().max(64).default(""),
  /** Display price, e.g. "₹699". */
  price: z.string().trim().max(40).default(""),
  calendarId: z.string().trim().max(64).default(""),
  /** Paid webinar: the order bump and the one-time VIP upgrade on the thank-you page. */
  orderBumpPrice: z.string().trim().max(40).default(""),
  upsellPrice: z.string().trim().max(40).default(""),
  upsellLink: link,
  /** Lead magnet: the guide or video people get. */
  resourceLink: link,
  /** Paid VSL: the video sales letter (YouTube unlisted, Vimeo or an .mp4 link) on the locked watch page. */
  videoUrl: link,
  /** Paid VSL: minutes of the video they must actually watch before "Book your call" appears (0 = straight away). */
  bookAfterMinutes: z.coerce.number().int("Use whole minutes").min(0, "0 or more minutes").max(600, "At most 600 minutes").default(10),
  whatsappChannel: z.enum(["qr", "api", "none"]).default("qr"),
  /** Tracking (T2): the Meta dataset (pixel) for the funnel's pages and Conversions API events; "" = the site's default. */
  metaDatasetId: z.union([z.literal(""), z.string().uuid()]).default(""),
  /** Code added to every page of the funnel (head and end of body), e.g. Microsoft Clarity. Needs funnels.custom_code to change. */
  headCode: z.string().max(20000, "Keep the code under 20,000 characters").default(""),
  bodyCode: z.string().max(20000, "Keep the code under 20,000 characters").default(""),
  /** Automatic Meta events (T7), by switch; a missing switch is on when the funnel has a dataset. */
  autoEvents: autoMetaSettingsSchema,
});
export type FunnelSettings = z.infer<typeof funnelSettingsSchema>;

export function parseFunnelSettings(raw: unknown): FunnelSettings {
  const r = funnelSettingsSchema.safeParse(raw ?? {});
  if (r.success) return r.data;
  // Keep what's valid; reset just the bad fields.
  const base = funnelSettingsSchema.parse({});
  const obj = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  for (const key of Object.keys(base) as (keyof FunnelSettings)[]) {
    const one = funnelSettingsSchema.shape[key].safeParse(obj[key]);
    if (one.success) (base as Record<string, unknown>)[key] = one.data;
  }
  return base;
}

function safeZone(tz: string) {
  try {
    new Intl.DateTimeFormat("en-IN", { timeZone: tz });
    return tz;
  } catch {
    return "Asia/Kolkata";
  }
}

/** The next given weekday (0 = Sunday) at HH:MM in the time zone, at least `minDays` from now. */
export function nextEventStart(tz = "Asia/Kolkata", weekday = 6, time = "19:00", minDays = 3, now = new Date()): string {
  const zone = safeZone(tz);
  for (let d = minDays; d < minDays + 8; d++) {
    const ymd = ymdInZone(new Date(now.getTime() + d * 86_400_000), zone);
    const [y, m, day] = ymd.split("-").map(Number) as [number, number, number];
    if (new Date(Date.UTC(y, m - 1, day)).getUTCDay() === weekday) return zonedTimeToUtc(ymd, time, zone).toISOString();
  }
  return zonedTimeToUtc(ymdInZone(new Date(now.getTime() + minDays * 86_400_000), zone), time, zone).toISOString();
}

/** "YYYYMMDDTHHMMSSZ" for calendar links. */
const calStamp = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

/** A Google Calendar "add event" link for the funnel's event. */
export function addToCalendarLink(title: string, start: Date, minutes: number, details: string) {
  const end = new Date(start.getTime() + minutes * 60_000);
  const q = new URLSearchParams({ action: "TEMPLATE", text: title, dates: `${calStamp(start)}/${calStamp(end)}`, details });
  return `https://calendar.google.com/calendar/render?${q.toString()}`;
}

/**
 * {{funnel.*}} merge fields. `roomLink`: the contact's own webinar room link (in-app room), when known.
 * `trackedJoin`: Zoom / Meet rooms, the linked webinar's tracked join link (used instead of the raw link).
 * event_start reads like "Saturday, 14 March, 7:00 pm IST".
 */
export function funnelMergeFields(name: string, settings: FunnelSettings, roomLink?: string | null, trackedJoin?: string | null): Record<string, string> {
  const zone = safeZone(settings.timezone);
  const start = settings.eventStart ? new Date(settings.eventStart) : null;
  const valid = start && !Number.isNaN(start.getTime()) ? start : null;
  const fmt = (o: Intl.DateTimeFormatOptions) => (valid ? new Intl.DateTimeFormat("en-IN", { timeZone: zone, ...o }).format(valid) : "");
  const tzName = valid ? (new Intl.DateTimeFormat("en-IN", { timeZone: zone, timeZoneName: "short" }).formatToParts(valid).find((p) => p.type === "timeZoneName")?.value ?? "") : "";
  const date = fmt({ weekday: "long", day: "numeric", month: "long" });
  const time = fmt({ hour: "numeric", minute: "2-digit" }).replace(/\s?(am|pm)$/i, (m) => ` ${m.trim().toLowerCase()}`);
  const title = settings.eventTitle || name;
  const join = settings.room === "in_app" ? (roomLink ?? "") : settings.joinLink ? (trackedJoin ?? settings.joinLink) : "";
  return {
    name,
    event_title: title,
    event_start: valid ? `${date}, ${time} ${tzName}`.trim() : "",
    event_start_iso: valid ? valid.toISOString() : "",
    event_date: date,
    event_time: valid ? `${time} ${tzName}`.trim() : "",
    timezone: zone,
    join_link: join,
    room_link: join,
    replay_link: settings.replayLink || (settings.room === "in_app" ? (roomLink ?? "") : ""),
    whatsapp_group_link: settings.whatsappGroupLink,
    host_name: settings.hostName,
    offer_link: settings.offerLink,
    price: settings.price,
    order_bump_price: settings.orderBumpPrice,
    upsell_price: settings.upsellPrice,
    upsell_link: settings.upsellLink,
    resource_link: settings.resourceLink,
    video_url: settings.videoUrl,
    book_after_minutes: String(settings.bookAfterMinutes),
    /** Paid VSL: the contact's own link to the watch page (filled in per contact by automations). */
    watch_link: "",
    calendar_link: valid ? addToCalendarLink(title, valid, settings.durationMinutes, settings.room === "in_app" ? "Your joining link is in your email and WhatsApp." : join) : "",
  };
}

/** The custom values a funnel writes (so {{custom_values.*}} tags keep working) and the setting each comes from. */
export const FUNNEL_CUSTOM_VALUES = [
  { key: "whatsapp_group_link", name: "WhatsApp group link", field: "whatsapp_group_link" },
  { key: "join_link", name: "Join link", field: "join_link" },
  { key: "replay_link", name: "Replay link", field: "replay_link" },
  { key: "offer_link", name: "Offer link", field: "offer_link" },
  { key: "host_name", name: "Host name", field: "host_name" },
] as const;

/** Marks copy the user should replace before going live (publishing warns while any is left). */
export const PLACEHOLDER = "[EDIT]";
