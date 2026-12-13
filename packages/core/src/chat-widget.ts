import { messagingChannels, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { nextTimeWindow, WEEKDAYS, ymdInZone, type Weekday } from "./availability";
import { isPermissionDenied, UserFacingError } from "./errors";
import { storedPhone } from "./phone";
import { windowDays } from "./workflow-schema";

/**
 * Website chat widget (docs/CONVERSATIONS.md "Chat widget"). A visitor starts a chat on the client's website (name,
 * email or phone, first message); it lands in Conversations on the "chat" channel and the team's chat replies show
 * in the widget, which asks for new messages every few seconds while it's open.
 *
 * The visitor's session is a signed token: the conversation, the widget and when the chat started. It only shows chat
 * messages from that moment on, so typing someone else's email never shows their earlier messages.
 */

export type ChatHours = { on: boolean; days: Weekday[]; from: string; to: string };
export type ChatWidgetSettings = { enabled: boolean; title: string; greeting: string; color: string; askPhone: boolean; hours: ChatHours; awayMessage: string; position: "left" | "right" };
export type ChatMessage = { id: string; direction: "inbound" | "outbound"; body: string; createdAt: string; sender: string | null; /** Pass back as `after` to get only newer messages. */ cursor: string };

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export const chatWidgetInput = z.object({
  enabled: z.boolean().default(true),
  title: z.string().trim().max(60).default(""),
  greeting: z.string().trim().max(300).default(""),
  color: z
    .string()
    .trim()
    .regex(/^#[0-9a-f]{6}$/i, "Pick a colour like #2563eb")
    .default("#2563eb"),
  askPhone: z.boolean().default(false),
  /** Office hours (docs/CONVERSATIONS.md "Office hours"): outside them the widget says the team is away. */
  hours: z
    .object({
      on: z.boolean().default(false),
      days: z.array(z.enum(WEEKDAYS)).max(7).default(["mon", "tue", "wed", "thu", "fri", "sat"]),
      from: z.string().regex(HHMM, "Pick a start time").default("10:00"),
      to: z.string().regex(HHMM, "Pick an end time").default("19:00"),
    })
    .default({ on: false, days: ["mon", "tue", "wed", "thu", "fri", "sat"], from: "10:00", to: "19:00" })
    .refine((h) => !h.on || h.days.length > 0, { message: "Pick the days you're open", path: ["days"] })
    .refine((h) => !h.on || h.from < h.to, { message: "Office hours must end after they start", path: ["to"] }),
  awayMessage: z.string().trim().max(300).default(""),
  position: z.enum(["left", "right"]).default("right"),
});

export const chatStartInput = z
  .object({
    name: z.string().trim().min(1, "Enter your name").max(100),
    email: z.string().trim().max(200).default(""),
    phone: z.string().trim().max(40).default("").transform(storedPhone),
    message: z.string().trim().min(1, "Write a message").max(2000, "Keep it under 2,000 characters"),
  })
  .refine((v) => v.email || v.phone, { message: "Enter your email or phone number", path: ["email"] })
  .refine((v) => !v.email || z.email().safeParse(v.email).success, { message: "Enter a valid email", path: ["email"] })
  .refine((v) => !v.phone || v.phone.replace(/\D/g, "").length >= 7, { message: "Enter a phone number with its country code", path: ["phone"] });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function chatKey() {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw) throw new Error("APP_ENCRYPTION_KEY is not set");
  return createHmac("sha256", Buffer.from(raw, "base64")).update("chat-widget-session").digest();
}
const sign = (body: string) => createHmac("sha256", chatKey()).update(body).digest("base64url");

/** The visitor's session: `<conversation>.<since ms>.<signature>`, valid for this widget only. */
export function chatToken(channelId: string, conversationId: string, since: Date) {
  const body = `${conversationId}.${since.getTime()}`;
  return `${body}.${sign(`${channelId}.${body}`)}`;
}
export function readChatToken(channelId: string, token: string): { conversationId: string; since: Date } | null {
  const [conv, ms, sig, ...rest] = (token ?? "").split(".");
  if (!conv || !ms || !sig || rest.length || !UUID.test(conv) || !/^\d{10,16}$/.test(ms)) return null;
  const expected = sign(`${channelId}.${conv}.${ms}`);
  if (sig.length !== expected.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  return { conversationId: conv, since: new Date(Number(ms)) };
}

function friendly(error: unknown): never {
  const code = (error as { cause?: { code?: string } }).cause?.code;
  if (code === "P0002") throw new UserFacingError("Chat isn't available right now.");
  if (code === "P0004") throw new UserFacingError("Too many messages. Please wait a minute and try again.");
  if (code === "22023") throw new UserFacingError("Check your details and message, then try again.");
  throw error;
}

// ── Team side (as the signed-in person, under RLS) ─────────────────────────────────────

/** The account's chat widget, if it has been set up. */
export async function getChatWidget(tx: UserTx, subAccountId: string): Promise<{ id: string; settings: ChatWidgetSettings } | null> {
  const [row] = await tx
    .select({ id: messagingChannels.id, settings: messagingChannels.settings })
    .from(messagingChannels)
    .where(and(eq(messagingChannels.subAccountId, subAccountId), eq(messagingChannels.kind, "chat")));
  if (!row) return null;
  return { id: row.id, settings: chatWidgetSettings(row.settings) };
}

/** The settings as stored on the channel row (flat: the column holds plain values), and back. */
function storedSettings(s: ChatWidgetSettings): Record<string, string | boolean> {
  const { hours, ...rest } = s;
  return { ...rest, hoursOn: hours.on, hoursDays: hours.days.join(","), hoursFrom: hours.from, hoursTo: hours.to };
}
export function chatWidgetSettings(stored: Record<string, unknown> | null | undefined): ChatWidgetSettings {
  const { hoursOn, hoursDays, hoursFrom, hoursTo, ...rest } = stored ?? {};
  const hours = typeof hoursDays === "string" ? { on: hoursOn === true, days: hoursDays ? hoursDays.split(",") : [], from: hoursFrom || undefined, to: hoursTo || undefined } : undefined;
  const parsed = chatWidgetInput.safeParse({ ...rest, color: (rest as { color?: string }).color || undefined, hours });
  // Settings saved by an older version (or edited by hand) still open: broken office hours count as off.
  return parsed.success ? parsed.data : chatWidgetInput.parse({ ...rest, color: (rest as { color?: string }).color || undefined });
}

/** Sets up or changes the chat widget (admins). Returns its id (for the embed code). */
export async function saveChatWidget(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, input: z.input<typeof chatWidgetInput>) {
  const settings = storedSettings(chatWidgetInput.parse(input));
  try {
    const [row] = await tx
      .insert(messagingChannels)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, kind: "chat", address: "website", displayName: String(settings.title) || null, settings, encryptedSecret: "", createdBy: scope.userId })
      .onConflictDoUpdate({ target: [messagingChannels.subAccountId, messagingChannels.kind], targetWhere: sql`kind <> 'whatsapp_qr'`, set: { settings, displayName: String(settings.title) || null, lastError: null } })
      .returning({ id: messagingChannels.id });
    return row!.id;
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only admins can set up the chat widget.");
    throw error;
  }
}

/** The code to paste before </body> on any website. */
export const chatEmbedCode = (origin: string, channelId: string) => `<script src="${origin}/chat.js" data-chat="${channelId}" async></script>`;

// ── Visitor side ───────────────────────────────────────────────────────────────────────

export type PublicChatWidget = {
  title: string;
  greeting: string;
  color: string;
  askPhone: boolean;
  business: string;
  position: "left" | "right";
  /** Office hours, e.g. "Mon–Sat, 10:00 am – 7:00 pm (IST)"; null when not set. */
  hoursText: string | null;
  /** Outside office hours right now. */
  away: boolean;
  /** When they're next open, e.g. "tomorrow at 10:00 am" or "Mon at 10:00 am"; null when not away. */
  backAt: string | null;
  /** What the widget says while away (the account's own words, or the default). */
  awayMessage: string | null;
};

const clock = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
};
const zoneName = (tz: string, at: Date) => {
  try {
    return new Intl.DateTimeFormat("en-IN", { timeZone: tz, timeZoneName: "short" }).formatToParts(at).find((p) => p.type === "timeZoneName")?.value ?? tz;
  } catch {
    return tz;
  }
};

/** Whether the team is away right now, and how the widget says it (exported for tests). */
export function chatAwayState(raw: unknown, tz: string, awayMessage: string, now = new Date()): Pick<PublicChatWidget, "hoursText" | "away" | "backAt" | "awayMessage"> {
  const parsed = chatWidgetInput.shape.hours.safeParse(raw ?? undefined);
  const zone = (() => {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: tz });
      return tz;
    } catch {
      return "Asia/Kolkata";
    }
  })();
  if (!parsed.success || !parsed.data.on) return { hoursText: null, away: false, backAt: null, awayMessage: null };
  const h = parsed.data;
  const hoursText = `${windowDays(h.days).replace(/^any day$/, "Every day")}, ${clock(h.from)} – ${clock(h.to)} (${zoneName(zone, now)})`;
  const next = nextTimeWindow(now, zone, h.days, h.from, h.to);
  if (!next) return { hoursText, away: false, backAt: null, awayMessage: null };
  const today = ymdInZone(now, zone);
  const day = ymdInZone(next, zone);
  const tomorrow = ymdInZone(new Date(now.getTime() + 86_400_000), zone);
  const when = day === today ? "today" : day === tomorrow ? "tomorrow" : new Intl.DateTimeFormat("en-IN", { timeZone: zone, weekday: "short" }).format(next);
  const backAt = `${when} at ${clock(h.from)}`;
  const message = awayMessage.trim() || `We're away right now. Leave a message and we'll reply when we're back, ${backAt}.`;
  return { hoursText, away: true, backAt, awayMessage: message };
}

/** The widget's look (withAnon). Null when it's off or doesn't exist. */
export async function publicChatWidget(tx: UserTx, channelId: string, now = new Date()): Promise<PublicChatWidget | null> {
  if (!UUID.test(channelId)) return null;
  const [row] = await tx.execute<{ title: string; greeting: string; color: string; ask_phone: boolean; business: string; time_zone: string; hours: unknown; away_message: string; button_side: string }>(
    sql`select * from app.chat_widget(${channelId}::uuid)`,
  );
  if (!row) return null;
  return {
    title: row.title,
    greeting: row.greeting,
    color: row.color,
    askPhone: row.ask_phone,
    business: row.business,
    position: row.button_side === "left" ? "left" : "right",
    ...chatAwayState(row.hours, row.time_zone, row.away_message ?? "", now),
  };
}

/** Starts a chat (withAnon): returns the visitor's session token. */
export async function startChat(tx: UserTx, channelId: string, input: z.input<typeof chatStartInput>) {
  if (!UUID.test(channelId)) throw new UserFacingError("Chat isn't available right now.");
  const d = chatStartInput.parse(input);
  const [row] = await tx
    .execute<{ conversation_id: string; started_at: string | Date | null }>(
      sql`select * from app.chat_start(${channelId}::uuid, ${JSON.stringify({ name: d.name, email: d.email, phone: d.phone })}::jsonb, ${d.message})`,
    )
    .catch(friendly);
  // The session starts at the first message (to the millisecond, rounded down so it's included). A blocked contact's
  // message isn't stored (docs/CONVERSATIONS.md "Blocking a contact"), so there is no time: the session starts now, never
  // at an empty time that would show them the thread's history.
  return chatToken(channelId, row!.conversation_id, row!.started_at ? new Date(row!.started_at) : new Date());
}

/** The chat's messages since the session started (withService, after the token is checked here). */
export async function chatMessages(tx: UserTx, channelId: string, token: string, after?: string | null): Promise<ChatMessage[] | null> {
  const s = readChatToken(channelId, token);
  if (!s) return null;
  const afterAt = after && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/.test(after) ? after : null;
  const rows = await tx.execute<{ id: string; direction: "inbound" | "outbound"; body: string; created_at: string | Date; cursor: string; sender: string | null }>(
    sql`select * from app.chat_visitor_messages(${channelId}::uuid, ${s.conversationId}::uuid, ${s.since.toISOString()}::timestamptz, ${afterAt}::timestamptz)`,
  );
  return rows.map((r) => ({ id: r.id, direction: r.direction, body: r.body, createdAt: new Date(r.created_at).toISOString(), sender: r.sender, cursor: r.cursor }));
}

/** The visitor's next message (withService, after the token is checked here). */
export async function sendChatMessage(tx: UserTx, channelId: string, token: string, body: string) {
  const s = readChatToken(channelId, token);
  if (!s) throw new UserFacingError("Your chat has expired. Please start a new one.");
  const text = z.string().trim().min(1, "Write a message").max(2000, "Keep it under 2,000 characters").parse(body);
  await tx.execute(sql`select app.chat_visitor_send(${channelId}::uuid, ${s.conversationId}::uuid, ${text})`).catch(friendly);
}

/**
 * The loader pasted on websites (`/chat.js`, data-chat="<widget id>"): a round button bottom-right (or left) that opens the
 * chat in a frame served by the app. It asks the app whether the widget is on (and its colour) before showing.
 */
export function chatScript(origin: string): string {
  const o = JSON.stringify(origin.replace(/\/+$/, "")).replace(/</g, "\\u003c");
  return `/* ASR website chat */
(function(w,d,O){'use strict';
if(w.asrChat)return;w.asrChat=1;
var S=d.currentScript;if(!S)return;try{if(S.src)O=new URL(S.src).origin}catch(e){}
var id=S.getAttribute('data-chat')||'';if(!/^[0-9a-f-]{36}$/i.test(id))return;
fetch(O+'/api/chat/'+id).then(function(r){return r.ok?r.json():null}).then(function(c){if(!c||!c.widget)return;if(d.body)show(c.widget);else d.addEventListener('DOMContentLoaded',function(){show(c.widget)})}).catch(function(){});
function show(c){
var open=false,f=null,b=d.createElement('button');
b.type='button';b.setAttribute('aria-label',c.title||'Chat with us');
var L=c.position==='left'?'left':'right';
b.style.cssText='position:fixed;'+L+':20px;bottom:20px;z-index:2147483646;width:56px;height:56px;border:0;border-radius:50%;cursor:pointer;box-shadow:0 6px 20px rgba(0,0,0,.25);display:flex;align-items:center;justify-content:center;background:'+c.color;
var chat='<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>';
var x='<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.5" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>';
b.innerHTML=chat;
function size(){if(!f)return;var m=w.innerWidth<480;f.style.width=m?'100%':'370px';f.style.height=m?'100%':'min(580px, calc(100% - 110px))';f.style[L]=m?'0':'20px';f.style.bottom=m?'0':'90px';f.style.borderRadius=m?'0':'14px';}
function toggle(v){open=v;if(open&&!f){f=d.createElement('iframe');f.src=O+'/chat/'+id;f.title=c.title||'Chat';f.setAttribute('allow','clipboard-write');f.style.cssText='position:fixed;z-index:2147483647;border:0;background:#fff;box-shadow:0 10px 40px rgba(0,0,0,.25)';size();d.body.appendChild(f)}
if(f)f.style.display=open?'block':'none';b.innerHTML=open?x:chat;b.style.display=open&&w.innerWidth<480?'none':'flex'}
b.onclick=function(){toggle(!open)};
w.addEventListener('resize',size);
w.addEventListener('message',function(e){if(e.origin===O&&e.data==='asr-chat-close')toggle(false)});
d.body.appendChild(b)}
})(window,document,${o});
`;
}
