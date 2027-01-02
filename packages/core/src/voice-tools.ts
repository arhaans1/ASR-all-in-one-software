import { calendarBlocks, type UserTx } from "@asr/db";
import { and, eq, gte, isNotNull, lte, sql } from "drizzle-orm";
import { searchBrain, type LoadedBrain } from "./ai-brain";
import { addDays, availableSlots, WEEKDAYS, ymdInZone, zonedTimeToUtc, type Busy, type Weekday } from "./availability";
import { addCalendarBlock, blockRangeFromLocal } from "./calendar-blocks";
import { personBusy } from "./calendar-sync";
import { listCalendars } from "./calendars";
import { getCallAvailability, requestCallback, sendCallAlert } from "./comm-calls";
import { markCommMeetingInviteFailed, sendCommMeetingInvite } from "./comm-cards";
import { call } from "./comm-rpc";
import { UserFacingError } from "./errors";
import type { LiveVoiceCall } from "./voice-agent";
import type { VoiceToolResult, VoiceToolSpec } from "./voice-agent-client";

/**
 * What the voice Account Manager can do during a call (docs/VOICE-AGENT.md "Actions"). Everything is for the one person
 * on the one live call and that client's account only: their own side (calendar, callbacks) as themselves (RLS), the
 * agency's side (meetings, tasks, notes) through app.voice_* functions that check the live call again.
 */

type Run = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
/** The rest of the app's actions, as the person on the call (the web app's own tool registry). */
export type AgentActions = {
  search: (query: string) => Promise<{ name: string; description: string; parameters: unknown }[]>;
  /** `changes`: it did more than read, so it's logged. */
  run: (name: string, args: Record<string, unknown>) => Promise<{ ok: boolean; text: string; changes: boolean }>;
};
export type VoiceToolRun = { call: LiveVoiceCall; userId: string; brain: () => Promise<LoadedBrain>; asPerson: Run; service: Run; fetch: typeof fetch; now: Date; actions?: AgentActions };
type Done = VoiceToolResult & { /** What to write in the action log. */ log?: string };
type VoiceTool = VoiceToolSpec & {
  /** It changes something: logged, and only pretended on a practice call. */
  acts?: boolean;
  run: (ctx: VoiceToolRun & { sub: string; agency: string }, args: Record<string, unknown>) => Promise<Done>;
};

const str = (v: unknown, max = 500) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const YMD = /^\d{4}-\d{2}-\d{2}$/;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const spoken = (d: Date, zone: string) => new Intl.DateTimeFormat("en-IN", { timeZone: zone, weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit" }).format(d);
const hhmm = (d: Date, zone: string) => new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);

async function zoneOf(ctx: { asPerson: Run; sub: string }): Promise<string> {
  const [r] = await ctx.asPerson((tx) => tx.execute<{ tz: string | null }>(sql`select timezone as tz from public.sub_accounts where id = ${ctx.sub}::uuid`));
  return r?.tz || "Asia/Kolkata";
}

// ── Meetings with the team ──

type Option = { id: string | null; name: string; when: string; minutes: number; days: Weekday[]; from: string; to: string; timezone: string; hosts: { id: string; name: string }[] };
const LOOK_DAYS = 14;

/** A named meeting, or the only one there is; else which ones there are. */
function pickOption(all: Option[], name: string): Option | null {
  const open = all.filter((o) => o.hosts.length);
  const q = name.toLowerCase();
  return open.find((o) => o.name.toLowerCase() === q) ?? (q ? open.find((o) => o.name.toLowerCase().includes(q) || q.includes(o.name.toLowerCase())) : undefined) ?? (open.length === 1 ? open[0]! : null);
}

/** Free starts from `from` on, with who's free at each: hours of the meeting, minus their own calendars and everything the app knows. */
export async function meetingSlots(ctx: Pick<VoiceToolRun, "service" | "fetch" | "now" | "userId"> & { call: { id: string } }, o: Option, fromYmd: string, days: number): Promise<Map<number, string[]>> {
  const today = ymdInZone(ctx.now, o.timezone);
  const first = fromYmd > today ? fromYmd : today;
  const skip = Math.round((Date.parse(first) - Date.parse(today)) / 86_400_000);
  if (skip > 60) return new Map();
  const from = zonedTimeToUtc(first, "00:00", o.timezone);
  const to = zonedTimeToUtc(addDays(first, days + 1), "00:00", o.timezone);
  const ids = o.hosts.map((h) => h.id);
  const known = await ctx.service((tx) => call<{ host: string; start: string; end: string }[]>(tx, sql`select app.voice_hosts_busy(${ctx.call.id}::uuid, ${ctx.userId}::uuid, array[${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)}], ${from.toISOString()}::timestamptz, ${to.toISOString()}::timestamptz) as v`));
  const out = new Map<number, string[]>();
  await Promise.all(
    ids.map(async (id) => {
      const own = await ctx.service((tx) => personBusy(tx, id, from, to, ctx.fetch));
      // Their calendar can't be read right now: better not to offer them than to book over something.
      if (!own) return;
      const busy: Busy[] = [...own, ...known.filter((k) => k.host === id).map((k) => ({ start: new Date(k.start), end: new Date(k.end) }))];
      const settings = {
        durationMinutes: o.minutes, slotIntervalMinutes: 30, bufferMinutes: 0, minNoticeMinutes: 60, maxDaysAhead: 60, timezone: o.timezone,
        weeklyHours: Object.fromEntries(WEEKDAYS.filter((d) => o.days.includes(d)).map((d) => [d, [{ start: o.from, end: o.to }]])), blockedDates: [],
      };
      for (const [ymd, list] of availableSlots(settings, busy, ctx.now, skip + days)) if (ymd >= first) for (const s of list) out.set(s.getTime(), [...(out.get(s.getTime()) ?? []), id]);
    }),
  );
  return new Map([...out].sort(([a], [b]) => a - b));
}

const loadOptions = (ctx: Pick<VoiceToolRun, "service" | "userId" | "call">) => ctx.service((tx) => call<Option[]>(tx, sql`select app.voice_meeting_options(${ctx.call.id}::uuid, ${ctx.userId}::uuid) as v`));
const whichMeeting = (all: Option[]): Done => {
  const open = all.filter((o) => o.hosts.length);
  if (!open.length) return { ok: false, text: "No meetings can be booked on calls right now. Offer a callback instead (request_callback)." };
  return { ok: true, text: `Which meeting? Use the one that fits, or ask them:\n${open.map((o) => `- ${o.name} (${o.minutes} minutes${o.when ? `; ${o.when}` : ""})`).join("\n")}` };
};

/** A few times spread over the days, easy to say out loud. */
function spread(slots: number[], zone: string, most = 6): number[] {
  const byDay = new Map<string, number[]>();
  for (const s of slots) byDay.set(ymdInZone(new Date(s), zone), [...(byDay.get(ymdInZone(new Date(s), zone)) ?? []), s]);
  const out: number[] = [];
  for (const day of byDay.values()) {
    out.push(day[0]!);
    if (day.length > 3) out.push(day[Math.floor(day.length / 2)]!);
    if (out.length >= most) break;
  }
  return out.slice(0, most);
}

export const VOICE_TOOLS: VoiceTool[] = [
  {
    name: "search_knowledge",
    description: "Looks something up in the agency's documents, questions and answers, services and prices. Use it before saying you don't know.",
    parameters: { type: "object", properties: { query: { type: "string", description: "What to look up, in a few words" } }, required: ["query"] },
    async run(ctx, args) {
      const found = searchBrain(await ctx.brain(), str(args.query));
      return { ok: true, text: found.length ? found.map((f) => `${f.title}:\n${f.text}`).join("\n\n") : "Nothing about that is written down. Say you'll check with the team." };
    },
  },
  {
    name: "find_meeting_times",
    description: "Free times for a meeting between the client and the right person on the agency's team (a strategist, a consultant, the media buyer). Offer them two or three, not all.",
    parameters: {
      type: "object",
      properties: {
        meeting: { type: "string", description: "Which meeting, by name. Empty: you get the list of meetings" },
        from_date: { type: "string", description: "First day to look at, YYYY-MM-DD. Empty: from today" },
      },
      required: [],
    },
    async run(ctx, args) {
      const all = await loadOptions(ctx);
      const o = pickOption(all, str(args.meeting));
      if (!o) return whichMeeting(all);
      const zone = await zoneOf(ctx);
      const from = str(args.from_date);
      const slots = await meetingSlots(ctx, o, YMD.test(from) ? from : ymdInZone(ctx.now, o.timezone), LOOK_DAYS);
      if (!slots.size) return { ok: true, text: `No free time for "${o.name}" in those two weeks. Offer a later date or a callback.` };
      return { ok: true, text: `Free for "${o.name}" (${o.minutes} minutes), their time:\n${spread([...slots.keys()], zone).map((s) => `- ${spoken(new Date(s), zone)} (date ${ymdInZone(new Date(s), zone)}, time ${hhmm(new Date(s), zone)})`).join("\n")}\nOther times on those days may be free too: book_meeting tells you.` };
    },
  },
  {
    name: "book_meeting",
    description: "Books a meeting with the agency's team and posts it, with its link, in the client's chat. Only after they agreed to the day and time.",
    parameters: {
      type: "object",
      properties: {
        meeting: { type: "string", description: "Which meeting, by name" },
        date: { type: "string", description: "YYYY-MM-DD, their time" },
        time: { type: "string", description: "HH:MM, 24-hour, their time" },
        about: { type: "string", description: "What they want to cover, for the person they're meeting" },
      },
      required: ["date", "time"],
    },
    acts: true,
    async run(ctx, args) {
      const all = await loadOptions(ctx);
      const o = pickOption(all, str(args.meeting));
      if (!o) return { ...whichMeeting(all), ok: false };
      const [date, time] = [str(args.date), str(args.time)];
      if (!YMD.test(date) || !HHMM.test(time)) return { ok: false, text: "Give the date as YYYY-MM-DD and the time as HH:MM." };
      const zone = await zoneOf(ctx);
      const at = zonedTimeToUtc(date, time, zone);
      const slots = await meetingSlots(ctx, o, ymdInZone(at, o.timezone), 3);
      const free = slots.get(at.getTime());
      if (!free) {
        const near = [...slots.keys()].sort((a, b) => Math.abs(a - at.getTime()) - Math.abs(b - at.getTime())).slice(0, 3).sort((a, b) => a - b);
        return { ok: false, text: `That time isn't free.${near.length ? ` The nearest ones are ${near.map((s) => `${spoken(new Date(s), zone)} (date ${ymdInZone(new Date(s), zone)}, time ${hhmm(new Date(s), zone)})`).join("; ")}.` : " Nothing near it is free either; look further with find_meeting_times."}` };
      }
      const host = free[Math.floor(Math.random() * free.length)]!;
      const m = await ctx.service((tx) => call<{ id: string; title: string; host: string }>(tx, sql`select app.voice_book_meeting(${ctx.call.id}::uuid, ${ctx.userId}::uuid, ${o.id}::uuid, ${host}::uuid, ${at.toISOString()}::timestamptz, ${str(args.about, 1500)}) as v`));
      const sent = await ctx.service((tx) => sendCommMeetingInvite(tx, m.id, ctx.fetch)).catch(async (error: unknown) => {
        await ctx.service((tx) => markCommMeetingInviteFailed(tx, m.id, error)).catch(() => undefined);
        return "failed" as const;
      });
      return {
        ok: true,
        text: `Booked: ${m.title}, ${spoken(at, zone)}, with ${m.host}. ${sent === "sent" ? "The invite with the meeting link was emailed, and it's in the chat." : "It's in the chat; the team will add the meeting link there."}`,
        log: `Booked "${m.title}" with ${m.host} for ${spoken(at, zone)}`,
      };
    },
  },
  {
    name: "create_task",
    description: "Gives the agency's team a task for this client: anything they ask for that you can't do yourself on this call.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "What needs doing, short" },
        details: { type: "string", description: "What they said about it" },
        due_date: { type: "string", description: "YYYY-MM-DD, when they need it by. Empty if they didn't say" },
      },
      required: ["title"],
    },
    acts: true,
    async run(ctx, args) {
      const title = str(args.title, 300);
      const due = str(args.due_date);
      const who = await ctx.service((tx) => call<string>(tx, sql`select app.voice_add_task(${ctx.call.id}::uuid, ${ctx.userId}::uuid, ${title}, ${str(args.details, 3000)}, ${YMD.test(due) ? due : null}::date) as v`));
      return { ok: true, text: `${who} has the task "${title}".`, log: `Gave ${who} a task: ${title}` };
    },
  },
  {
    name: "add_note",
    description: "Writes down something the team should know about this client (a preference, a concern, news). They aren't told about it.",
    parameters: { type: "object", properties: { text: { type: "string", description: "The note" } }, required: ["text"] },
    acts: true,
    async run(ctx, args) {
      const text = str(args.text, 1000);
      const saved = await ctx.service((tx) => call<boolean>(tx, sql`select app.voice_add_note(${ctx.call.id}::uuid, ${ctx.userId}::uuid, ${text}) as v`));
      return saved ? { ok: true, text: "Noted.", log: `Noted: ${text}` } : { ok: false, text: "There are enough notes on this call." };
    },
  },
  {
    name: "request_callback",
    description: "Asks the agency's Account Manager to call them back at a time that suits them.",
    parameters: {
      type: "object",
      properties: {
        date: { type: "string", description: "YYYY-MM-DD, their time" },
        time: { type: "string", description: "HH:MM, 24-hour, their time" },
        about: { type: "string", description: "What it's about" },
      },
      required: ["date", "time"],
    },
    acts: true,
    async run(ctx, args) {
      const [date, time] = [str(args.date), str(args.time)];
      if (!YMD.test(date) || !HHMM.test(time)) return { ok: false, text: "Give the date as YYYY-MM-DD and the time as HH:MM." };
      const zone = await zoneOf(ctx);
      const at = zonedTimeToUtc(date, time, zone);
      if (at.getTime() < ctx.now.getTime()) return { ok: false, text: "That time has passed. Ask for a later one." };
      const id = await ctx.asPerson((tx) => requestCallback(tx, { subAccountId: ctx.sub, preferredAt: at.toISOString(), note: str(args.about, 300) }));
      await sendCallAlert(ctx.service, "callback", id);
      return { ok: true, text: `The team knows: a callback around ${spoken(at, zone)}.`, log: `Asked for a callback around ${spoken(at, zone)}` };
    },
  },
  {
    name: "block_calendar",
    description: "Turns the client's own booking calendars off for some days or hours, so nobody can book then (they're on holiday, or busy). Bookings already made stay.",
    parameters: {
      type: "object",
      properties: {
        from_date: { type: "string", description: "First day, YYYY-MM-DD" },
        to_date: { type: "string", description: "Last day, YYYY-MM-DD. Empty: the same day" },
        from_time: { type: "string", description: "HH:MM, only for part of one day" },
        to_time: { type: "string", description: "HH:MM, only for part of one day" },
        calendar: { type: "string", description: "One calendar's name. Empty: all of them" },
        reason: { type: "string", description: "A word or two, like Holiday" },
      },
      required: ["from_date"],
    },
    acts: true,
    async run(ctx, args) {
      const zone = await zoneOf(ctx);
      const [ft, tt] = [str(args.from_time), str(args.to_time)];
      const range = blockRangeFromLocal({ date: str(args.from_date), endDate: str(args.to_date) || null, allDay: !ft && !tt, from: ft || null, to: tt || null }, zone);
      if (range.endsAt.getTime() < ctx.now.getTime()) return { ok: false, text: "Those dates have passed." };
      const name = str(args.calendar).toLowerCase();
      return ctx.asPerson(async (tx) => {
        const all = (await listCalendars(tx, ctx.sub)).filter((c) => c.status === "active");
        const picked = name ? all.filter((c) => c.name.toLowerCase().includes(name)) : all;
        if (!picked.length) return { ok: false, text: all.length ? `There's no calendar called that. They have: ${all.map((c) => c.name).join(", ")}.` : "They have no active booking calendar." };
        const scope = { agencyId: ctx.agency, subAccountId: ctx.sub };
        for (const c of picked) await addCalendarBlock(tx, scope, { calendarId: c.id, title: str(args.reason, 100) || "Blocked on a call", ...range });
        const [b] = await tx.execute<{ n: number }>(sql`select count(*)::int as n from public.appointments where sub_account_id = ${ctx.sub}::uuid and status not in ('cancelled') and starts_at < ${range.endsAt.toISOString()}::timestamptz and ends_at > ${range.startsAt.toISOString()}::timestamptz`);
        const when = `${spoken(range.startsAt, zone)} to ${spoken(new Date(range.endsAt.getTime() - (ft ? 0 : 60_000)), zone)}`;
        return {
          ok: true,
          text: `No new bookings on ${picked.map((c) => c.name).join(", ")} from ${when}.${b?.n ? ` ${b.n} booking${b.n === 1 ? " is" : "s are"} already there in that time and stay${b.n === 1 ? "s" : ""}: ask what they'd like to do about ${b.n === 1 ? "it" : "them"}.` : ""}`,
          log: `Blocked ${picked.map((c) => c.name).join(", ")} from ${when}`,
        };
      });
    },
  },
  {
    name: "unblock_calendar",
    description: "Opens the client's booking calendars again: removes the blocked times that fall within these days.",
    parameters: { type: "object", properties: { from_date: { type: "string", description: "YYYY-MM-DD" }, to_date: { type: "string", description: "YYYY-MM-DD. Empty: the same day" } }, required: ["from_date"] },
    acts: true,
    async run(ctx, args) {
      const zone = await zoneOf(ctx);
      const r = blockRangeFromLocal({ date: str(args.from_date), endDate: str(args.to_date) || null, allDay: true }, zone);
      const gone = await ctx.asPerson((tx) =>
        tx.delete(calendarBlocks).where(and(eq(calendarBlocks.subAccountId, ctx.sub), isNotNull(calendarBlocks.calendarId), gte(calendarBlocks.startsAt, r.startsAt), lte(calendarBlocks.endsAt, r.endsAt))).returning({ id: calendarBlocks.id }),
      );
      return gone.length ? { ok: true, text: `Open again (${gone.length} blocked time${gone.length === 1 ? "" : "s"} removed).`, log: `Opened the calendars again from ${str(args.from_date)}${str(args.to_date) ? ` to ${str(args.to_date)}` : ""}` } : { ok: false, text: "There's no blocked time within those days that they can remove." };
    },
  },
  {
    name: "hand_off",
    description: "Connects them to a person on the team right now. First say one short line, that you're connecting them, then use it. For when they ask for a person, are upset, or need something you can't do.",
    parameters: { type: "object", properties: { person: { type: "string", description: "Who they want, by name. Empty: their Account Manager" }, about: { type: "string", description: "What it's about" } }, required: [] },
    acts: true,
    async run(ctx, args) {
      const a = await ctx.asPerson((tx) => getCallAvailability(tx, ctx.sub));
      const free = (a?.people ?? []).filter((p) => p.state === "online");
      const q = str(args.person).toLowerCase();
      const to = (q && free.find((p) => p.name.toLowerCase().includes(q))) || free.find((p) => p.manager) || free[0];
      if (!to) return { ok: false, text: "Nobody on the team can pick up right now. Offer a callback (request_callback) or a task for them (create_task)." };
      if (str(args.about)) await ctx.service((tx) => call(tx, sql`select app.voice_add_note(${ctx.call.id}::uuid, ${ctx.userId}::uuid, ${`Handed over to ${to.name}: ${str(args.about)}`}) as v`));
      return { ok: true, text: `Connecting them to ${to.name}.`, end: true, handOff: { id: to.id, name: to.name, manager: to.manager }, log: `Handed the call over to ${to.name}` };
    },
  },
  {
    name: "find_actions",
    description: "Finds other things that can be looked up or changed in the client's own account (contacts, deals, bookings, forms, pages, messages and more). Returns action names and their arguments for run_action.",
    parameters: { type: "object", properties: { query: { type: "string", description: "What you want to do, in a few words" } }, required: ["query"] },
    async run(ctx, args) {
      const found = ctx.actions ? await ctx.actions.search(str(args.query)) : [];
      return { ok: true, text: found.length ? JSON.stringify(found) : "There's no action for that. Give the team a task instead (create_task)." };
    },
  },
  {
    name: "run_action",
    description: "Runs one action from find_actions in the client's own account. Say what it will change and get a yes first.",
    parameters: { type: "object", properties: { action: { type: "string", description: "The action's name" }, arguments_json: { type: "string", description: "Its arguments, as a JSON object" } }, required: ["action", "arguments_json"] },
    acts: true,
    async run(ctx, args) {
      let given: unknown;
      try {
        given = JSON.parse(str(args.arguments_json, 20_000) || "{}");
      } catch {
        return { ok: false, text: "arguments_json isn't valid JSON." };
      }
      if (!ctx.actions || !given || typeof given !== "object" || Array.isArray(given)) return { ok: false, text: "That action can't be run." };
      const r = await ctx.actions.run(str(args.action, 80), given as Record<string, unknown>);
      return { ok: r.ok, text: r.text.length > 6000 ? `${r.text.slice(0, 6000)}…` : r.text, log: r.changes ? `Ran ${str(args.action, 80).replace(/_/g, " ")}` : undefined };
    },
  },
  {
    name: "end_call",
    description: "Hangs up. Use it only after you've both said goodbye.",
    parameters: { type: "object", properties: {}, required: [] },
    run: async () => ({ ok: true, text: "The call is ending.", end: true }),
  },
];

/** `actions`: whether the rest of the app's actions can be reached. */
export const voiceToolSpecs = (actions = false): VoiceToolSpec[] => VOICE_TOOLS.filter((t) => actions || !t.name.endsWith("_action") && !t.name.endsWith("_actions")).map(({ name, description, parameters }) => ({ name, description, parameters }));

const SUBLESS = new Set(["search_knowledge", "end_call"]);
/** Runs a tool; `log` is set when there's something to write down. Errors people can read come back as the answer. */
export async function useVoiceTool(ctx: VoiceToolRun, name: string, args: Record<string, unknown>): Promise<Done & { tried?: boolean }> {
  const tool = VOICE_TOOLS.find((t) => t.name === name);
  if (!tool) return { ok: false, text: "There's no such tool. Say you'll pass it on to the team." };
  const sub = ctx.call.subAccountId;
  // A practice call has no client account: nothing is changed.
  if (!sub && !SUBLESS.has(name)) return { ok: true, text: `(Practice call: nothing was really ${tool.acts ? "done" : "looked up"}. Carry on as if it worked${name === "find_meeting_times" ? ", with two made-up times this week" : ""}.)` };
  try {
    return { ...(await tool.run({ ...ctx, sub: sub ?? "", agency: ctx.call.agencyId }, args)), tried: tool.acts };
  } catch (error) {
    if (!(error instanceof UserFacingError)) console.error("voice tool failed", name, error instanceof Error ? error.message : "error");
    return { ok: false, text: error instanceof UserFacingError ? error.message : "That didn't work. Say you'll pass it on to the team.", tried: tool.acts };
  }
}
