import { z } from "zod";
import { ymdInZone, zonedTimeToUtc } from "./availability";
import { autoMetaSettingsSchema } from "./meta-event-schema";

/**
 * Browser-safe funnel settings: the settings every funnel has (event time, links, host, price) and the {{funnel.*}}
 * merge fields made from them. The funnel types and other basics without zod are in funnel-basics.ts (re-exported here);
 * browser code that needs only those imports @asr/core/funnel-basics, so zod stays out of its bundle.
 */

export * from "./funnel-basics";
import { parseWatchDelay } from "./funnel-basics";

const link = z
  .string()
  .trim()
  .max(1000)
  .refine((v) => v === "" || /^https?:\/\/[^\s]+$/i.test(v), "Use a full link starting with https://")
  .default("");

/** Minutes (number, or text as parseWatchDelay reads it), 0–600, kept to whole seconds. */
export const watchDelayMinutes = z
  .preprocess((v) => (typeof v === "string" ? (parseWatchDelay(v) ?? Number.NaN) : v), z.number({ error: "Use minutes (10 or 0.5) or m:ss (1:30)" }).min(0, "0 or more minutes").max(600, "At most 600 minutes"))
  .transform((m) => Math.round(m * 60) / 60);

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
  /** Lead magnet / lead generation: the guide, file or video people get. */
  resourceLink: link,
  /** Paid VSL: the video sales letter (YouTube unlisted, Vimeo or an .mp4 link) on the locked watch page. */
  videoUrl: link,
  /**
   * Paid VSL: minutes of the video they must actually watch before "Book your call" appears (0 = straight away). Whole
   * seconds: 0.5 is 30 s; text can also be "m:ss" ("1:30").
   */
  bookAfterMinutes: watchDelayMinutes.default(10),
  /** Lead generation: also email the lead magnet's link right after they opt in (part of the "Lead form submitted" automation). */
  sendResourceEmail: z.boolean().default(true),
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

/** The settings' fields without their defaults, all optional. */
type PatchShape<S extends z.ZodRawShape> = { [K in keyof S]: z.ZodOptional<S[K] extends z.ZodDefault<infer I> ? I : S[K]> };
const patchShape = <S extends z.ZodRawShape>(shape: S) =>
  Object.fromEntries(Object.entries(shape).map(([k, f]) => [k, (f instanceof z.ZodDefault ? (f.unwrap() as z.ZodType) : (f as z.ZodType)).optional()])) as unknown as PatchShape<S>;
const { autoEvents: _autoEvents, ...plainSettings } = funnelSettingsSchema.shape;

/**
 * Some of the settings, for a change or a new funnel: a field left out stays out. `funnelSettingsSchema.partial()` can't
 * do this: in Zod 4 a field with a default is filled in even when it's optional, so saving the result would reset every
 * setting that wasn't passed. (autoEvents has its default inside, so it's checked when the settings are saved.)
 */
export const funnelSettingsPatchSchema = z.object({ ...patchShape(plainSettings), autoEvents: z.record(z.string(), z.unknown()).optional() });
export type FunnelSettingsPatch = z.input<typeof funnelSettingsPatchSchema>;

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

/** A webinar funnel held on Zoom or Google Meet without its link yet: the platform's name ("Zoom", "Google Meet"), else null. */
export function missingJoinLink(f: { type: string; settings: Pick<FunnelSettings, "room" | "joinLink">; webinar?: { joinUrl: string | null } | null }): string | null {
  if (!f.type.includes("webinar") || f.settings.room === "in_app" || f.settings.joinLink || f.webinar?.joinUrl) return null;
  return f.settings.room === "zoom" ? "Zoom" : "Google Meet";
}

/**
 * {{funnel.*}} merge fields. `roomLink`: the contact's own webinar room link (in-app room), when known.
 * `trackedJoin`: Zoom / Meet rooms, the linked webinar's tracked join link (used instead of the raw link). It's used before
 * the Zoom / Meet link is added too: it shows a waiting message until then, so messages already sent keep working.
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
  const join = settings.room === "in_app" ? (roomLink ?? "") : (trackedJoin ?? settings.joinLink);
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
    book_after_minutes: String(Math.round(settings.bookAfterMinutes * 100) / 100),
    /** Paid VSL: the contact's own link to the watch page (filled in per contact by automations). */
    watch_link: "",
    calendar_link: valid ? addToCalendarLink(title, valid, settings.durationMinutes, settings.room === "in_app" ? "Your joining link is in your email and WhatsApp." : join) : "",
  };
}
