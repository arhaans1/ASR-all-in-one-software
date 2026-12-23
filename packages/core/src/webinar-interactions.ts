/**
 * Browser-safe: the timed moments of a webinar (EverWebinar-style) and the room settings.
 * Every moment has an `at` (seconds from the start of the session).
 */
import { z } from "zod";

const https = z
  .string()
  .trim()
  .max(1000)
  .refine((v) => /^https:\/\/[^\s]+$/.test(v), "Use a full https:// link");
const id = z.string().regex(/^[\w-]{4,40}$/);
const at = z.number().int().min(0).max(36_000);

export const chatLine = z.object({ id, type: z.literal("chat"), at, name: z.string().trim().min(1).max(60), text: z.string().trim().min(1).max(500), host: z.boolean().optional() });
export const offerMoment = z.object({
  id,
  type: z.literal("offer"),
  at,
  /** Hide again at this second (null: stays to the end). */
  until: at.nullable().optional(),
  title: z.string().trim().min(1).max(120),
  description: z.string().trim().max(400).optional(),
  buttonLabel: z.string().trim().min(1).max(60),
  url: https,
  image: z.union([https, z.literal("")]).optional(),
  /** Shows "Only N spots left", counting down while the offer is open. */
  spots: z.number().int().min(1).max(10_000).nullable().optional(),
  /** Shows a countdown of this many minutes from when the offer appears. */
  countdownMinutes: z.number().int().min(1).max(600).nullable().optional(),
});
export const pollMoment = z.object({
  id,
  type: z.literal("poll"),
  at,
  question: z.string().trim().min(1).max(200),
  options: z.array(z.string().trim().min(1).max(100)).min(2).max(6),
  /** How long the poll stays open (seconds). */
  duration: z.number().int().min(10).max(3600).default(60),
  showResults: z.boolean().default(true),
});
export const handoutMoment = z.object({ id, type: z.literal("handout"), at, name: z.string().trim().min(1).max(120), url: https });
export const announcementMoment = z.object({ id, type: z.literal("announcement"), at, until: at.nullable().optional(), text: z.string().trim().min(1).max(300) });

export const interaction = z.discriminatedUnion("type", [chatLine, offerMoment, pollMoment, handoutMoment, announcementMoment]);
export type Interaction = z.infer<typeof interaction>;
export type ChatLine = z.infer<typeof chatLine>;
export type OfferMoment = z.infer<typeof offerMoment>;
export type PollMoment = z.infer<typeof pollMoment>;
export type HandoutMoment = z.infer<typeof handoutMoment>;
export type AnnouncementMoment = z.infer<typeof announcementMoment>;

export const interactionsInput = z.array(interaction).max(3000);

export const roomSettings = z.object({
  hostName: z.string().trim().max(80).default(""),
  hostTitle: z.string().trim().max(80).default(""),
  /** "simulated": the scripted chat plays; attendees' messages go to the team as questions. "questions": a Q&A box only. "off": no chat. */
  chat: z.enum(["simulated", "questions", "off"]).default("simulated"),
  attendees: z
    .object({ enabled: z.boolean().default(true), min: z.number().int().min(0).max(100_000).default(40), max: z.number().int().min(0).max(100_000).default(180) })
    .default({ enabled: true, min: 40, max: 180 }),
  reactions: z.boolean().default(true),
  /** Late joiners after this many minutes are sent to the next session (0: anyone can join late). */
  lateJoinMinutes: z.number().int().min(0).max(600).default(0),
  /** Its funnel holds it on Zoom or Google Meet: without a join link yet, people see a waiting message, not our empty room (`awaitsJoinLink`). */
  outside: z.enum(["zoom", "meet"]).optional().catch(undefined),
});
export type RoomSettings = z.infer<typeof roomSettings>;

export function parseRoomSettings(raw: unknown): RoomSettings {
  const r = roomSettings.safeParse(raw ?? {});
  return r.success ? r.data : roomSettings.parse({});
}

/** Keeps the valid moments, sorted by time. */
export function parseInteractions(raw: unknown): Interaction[] {
  if (!Array.isArray(raw)) return [];
  const out: Interaction[] = [];
  for (const item of raw) {
    const r = interaction.safeParse(item);
    if (r.success) out.push(r.data);
  }
  return out.sort((a, b) => a.at - b.at);
}

export const newMomentId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

/** "1:02:03", "12:30", "45" → seconds. */
export function parseClock(v: string): number | null {
  const parts = v.trim().split(":").map((p) => p.trim());
  if (parts.length === 0 || parts.length > 3 || parts.some((p) => !/^\d+$/.test(p))) return null;
  return parts.reduce((s, p) => s * 60 + Number(p), 0);
}

export function formatClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}` : `${m}:${String(sec).padStart(2, "0")}`;
}

/**
 * Chat script import: one line per message, "time, name, message" (CSV or tab-separated). Time is
 * seconds or mm:ss or h:mm:ss. Lines that don't parse are returned as errors.
 */
export function parseChatScript(text: string): { lines: ChatLine[]; errors: number[] } {
  const lines: ChatLine[] = [];
  const errors: number[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line || /^time\s*[,\t]/i.test(line)) return;
    const m = line.match(/^"?([\d:]+)"?\s*[,\t]\s*("(?:[^"]|"")*"|[^,\t]*)\s*[,\t]\s*(.+)$/);
    const t = m ? parseClock(m[1]!) : null;
    const name = m ? m[2]!.replace(/^"|"$/g, "").replace(/""/g, '"').trim() : "";
    const msg = m ? m[3]!.trim().replace(/^"|"$/g, "").replace(/""/g, '"') : "";
    const parsed = chatLine.safeParse({ id: newMomentId() + i, type: "chat", at: t, name, text: msg });
    if (t === null || !parsed.success) errors.push(i + 1);
    else lines.push(parsed.data);
  });
  return { lines, errors };
}

/**
 * Simulated attendee count at a second of the session: climbs from min to max over the first
 * ~12% of the session, holds with a gentle wobble, and eases off over the last ~20%.
 * Deterministic for a session (same number for everyone at the same moment).
 */
export function simulatedAttendees(settings: RoomSettings["attendees"], second: number, durationSeconds: number, seed = 1): number {
  if (!settings.enabled) return 0;
  const { min, max } = settings;
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  const d = Math.max(60, durationSeconds);
  const t = Math.min(Math.max(second, 0), d) / d;
  const rise = Math.min(1, t / 0.12);
  const fall = t > 0.8 ? 1 - ((t - 0.8) / 0.2) * 0.35 : 1;
  const eased = 1 - (1 - rise) ** 3;
  const wobble = Math.sin((second / 47) * (1 + (seed % 7) / 10)) * 0.02 + Math.sin(second / 13 + seed) * 0.01;
  return Math.max(lo, Math.round(lo + (hi - lo) * eased * fall * (1 + wobble)));
}

/** What should be on screen at a second: chat lines so far, the open offer, the open poll, handouts, the announcement. */
export function momentsAt(items: Interaction[], second: number) {
  const chat = items.filter((i): i is ChatLine => i.type === "chat" && i.at <= second);
  const offers = items.filter((i): i is OfferMoment => i.type === "offer" && i.at <= second && (i.until == null || i.until > second));
  const polls = items.filter((i): i is PollMoment => i.type === "poll" && i.at <= second && second < i.at + i.duration);
  const handouts = items.filter((i): i is HandoutMoment => i.type === "handout" && i.at <= second);
  const announcement = items.filter((i): i is AnnouncementMoment => i.type === "announcement" && i.at <= second && (i.until == null || i.until > second)).pop() ?? null;
  return { chat, offer: offers.pop() ?? null, poll: polls.pop() ?? null, handouts, announcement };
}

/** Spots left on an offer: counts down from `spots` to about a third of it over 15 minutes. */
export function spotsLeft(offer: OfferMoment, second: number): number | null {
  if (!offer.spots) return null;
  const open = Math.max(0, second - offer.at);
  const floor = Math.max(1, Math.round(offer.spots / 3));
  return Math.max(floor, offer.spots - Math.floor((open / 900) * (offer.spots - floor)));
}

// ── Reminder emails ────────────────────────────────────────────────────────────────────

export const REMINDER_KINDS = [
  { key: "confirmation", label: "Confirmation", when: "Right after they register" },
  { key: "24h", label: "24 hours before", when: "A day before the session" },
  { key: "1h", label: "1 hour before", when: "An hour before" },
  { key: "15m", label: "15 minutes before", when: "15 minutes before" },
  { key: "start", label: "We're live", when: "When the session starts" },
  { key: "replay_attended", label: "Replay (attended)", when: "After the session, to people who came" },
  { key: "replay_missed", label: "Replay (missed)", when: "After the session, to people who didn't come" },
] as const;
export type ReminderKey = (typeof REMINDER_KINDS)[number]["key"];
export type ReminderSetting = { enabled: boolean; subject: string; body: string };

/** Merge fields: {{first_name}}, {{webinar}}, {{date_time}} (in their time zone), {{link}} (their room link). */
export const REMINDER_DEFAULTS: Record<ReminderKey, { subject: string; body: string }> = {
  confirmation: { subject: "You're registered: {{webinar}}", body: "Hi {{first_name}},\n\nYou're registered for \"{{webinar}}\" on {{date_time}}.\n\nYour link to join:\n{{link}}\n\nSee you there!" },
  "24h": { subject: "Tomorrow: {{webinar}}", body: "Hi {{first_name}},\n\nA reminder that \"{{webinar}}\" is tomorrow, {{date_time}}.\n\nYour link to join:\n{{link}}" },
  "1h": { subject: "Starting in 1 hour: {{webinar}}", body: "Hi {{first_name}},\n\n\"{{webinar}}\" starts in about an hour ({{date_time}}).\n\nYour link to join:\n{{link}}" },
  "15m": { subject: "Starting in 15 minutes: {{webinar}}", body: "Hi {{first_name}},\n\nWe start in 15 minutes. Grab a notebook and join a few minutes early.\n\nYour link to join:\n{{link}}" },
  start: { subject: "We're live: {{webinar}}", body: "Hi {{first_name}},\n\nWe're starting now!\n\nYour link to join:\n{{link}}" },
  replay_attended: { subject: "The replay: {{webinar}}", body: "Hi {{first_name}},\n\nThank you for joining \"{{webinar}}\". The replay is up for a limited time if you'd like to watch any part again.\n\n{{link}}" },
  replay_missed: { subject: "Sorry we missed you: {{webinar}}", body: "Hi {{first_name}},\n\nWe missed you at \"{{webinar}}\". The good news: the replay is up for a limited time.\n\nWatch it here:\n{{link}}" },
};

export function parseReminderSettings(raw: unknown): Record<ReminderKey, ReminderSetting> {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, Partial<ReminderSetting> | undefined>;
  return Object.fromEntries(
    REMINDER_KINDS.map(({ key }) => {
      const v = r[key] ?? {};
      return [key, { enabled: v.enabled !== false, subject: typeof v.subject === "string" && v.subject.trim() ? v.subject.slice(0, 200) : REMINDER_DEFAULTS[key].subject, body: typeof v.body === "string" && v.body.trim() ? v.body.slice(0, 5000) : REMINDER_DEFAULTS[key].body }];
    }),
  ) as Record<ReminderKey, ReminderSetting>;
}

export const fillReminder = (text: string, fields: Record<"first_name" | "webinar" | "date_time" | "link", string>) => text.replace(/\{\{\s*(first_name|webinar|date_time|link)\s*\}\}/g, (_, k: keyof typeof fields) => fields[k]);
