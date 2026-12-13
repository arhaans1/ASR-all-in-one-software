import "server-only";
import {
  answerQuestion,
  createEvergreenCopy,
  createWebinar,
  createYouTubeLive,
  deleteWebinar,
  disconnectYouTube,
  getWebinar,
  liveAttendees,
  liveConsole,
  listQuestions,
  parseYouTubeLive,
  REMINDER_KINDS,
  runHostAction,
  transitionYouTubeLive,
  updateWebinar,
  UserFacingError,
  webinarSettings,
  youtubeConnection,
  youtubeLiveDetails,
  youtubeStreamStatus,
  zonedLocalToIso,
  type HostAction,
  type WebinarSettings,
} from "@asr/core";
import { z } from "zod";
import { requireModuleAccess } from "./access";
import { iso, subArg, type McpCtx, type ToolFn } from "./context";

/**
 * Webinars, the rest of the webinar editor and host console (standing rule: every action a person can take works from
 * MCP): create, read and change every setting, delete, the evergreen copy of a finished live session, attendees'
 * questions, the live host console and the YouTube live stream. Same core steps as the app's actions, under RLS, with
 * the Webinars module.
 */

const momentsDoc =
  'Timed moments, each {id (4-40 letters, digits, - or _), type, at (seconds from the start)}: chat {name, text, host?} (scripted chat), offer {title, buttonLabel, url (https), description?, image?, until?, spots?, countdownMinutes?}, poll {question, options (2-6), duration (seconds, default 60), showResults}, handout {name, url}, announcement {text, until?}. Replaces the whole list.';

const settingsArgs = {
  title: z.string().max(200).optional(),
  description: z.string().max(3000).optional(),
  kind: z.enum(["live", "evergreen"]).optional().describe("evergreen: a recorded video on a schedule; live: one session you host from the console"),
  status: z.enum(["draft", "published"]).optional().describe("published opens registration (needs a video or stream link, or a Zoom/Meet link for live)"),
  video_url: z.string().max(1000).optional().describe('The video (evergreen: a Library video (MP4 or MOV, up to 50 MB), or a YouTube (unlisted) or Vimeo link; Google Drive links are refused) or stream link (live), https; "" removes it'),
  join_url: z.string().max(1000).optional().describe('Live on Zoom, Meet or another platform: the link the tracked join link sends people to; "" removes it'),
  duration_minutes: z.number().int().min(5).max(600).optional(),
  timezone: z.string().optional().describe("IANA time zone, e.g. Asia/Kolkata"),
  starts_at: z.string().optional().describe('Live: the session, "2026-12-10T19:00" in the webinar\'s time zone (or an ISO time with offset)'),
  daily_times: z.array(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)).max(12).optional().describe('Evergreen: session times each day, "HH:MM"'),
  schedule: z
    .object({
      weekdays: z.array(z.number().int().min(0).max(6)).max(7).optional().describe("Days the daily times run (0 = Sunday); empty: every day"),
      specificDates: z.array(z.string()).max(100).optional().describe('Extra one-off sessions, "YYYY-MM-DDTHH:MM"'),
      blackoutDates: z.array(z.string()).max(366).optional().describe('No sessions these days, "YYYY-MM-DD"'),
      justInTime: z.object({ enabled: z.boolean(), everyMinutes: z.number().int() }).optional().describe("A session starting every N minutes (15, 30, 60)"),
      instantWatch: z.boolean().optional().describe('"Watch now": start right after registering'),
      sessionsShown: z.number().int().min(1).max(20).optional(),
    })
    .optional()
    .describe("Evergreen schedule; only the parts passed change"),
  room: z
    .object({
      hostName: z.string().max(80).optional(),
      hostTitle: z.string().max(80).optional(),
      chat: z.enum(["simulated", "questions", "off"]).optional(),
      attendees: z.object({ enabled: z.boolean(), min: z.number().int().min(0), max: z.number().int().min(0) }).optional().describe("The attendee count shown in the room"),
      reactions: z.boolean().optional(),
      lateJoinMinutes: z.number().int().min(0).max(600).optional(),
    })
    .optional()
    .describe("Room settings; only the parts passed change"),
  moments: z.array(z.record(z.string(), z.unknown())).max(3000).optional().describe(momentsDoc),
  reminders: z
    .record(z.enum(REMINDER_KINDS.map((k) => k.key) as [string, ...string[]]), z.object({ enabled: z.boolean(), subject: z.string().max(200).optional(), body: z.string().max(5000).optional() }))
    .optional()
    .describe("Reminder emails by kind (confirmation, 24h, 1h, 15m, start, replay_attended, replay_missed); merge fields {{first_name}} {{webinar}} {{date_time}} {{link}}. Only the kinds passed change; a missing subject or body keeps the current one."),
  password: z.string().max(100).nullable().optional().describe("A password for the room (4+ characters); null removes it"),
  replay_hours: z.number().int().min(0).max(720).optional().describe("How long the replay stays open after a session (0: no replay)"),
  tags: z.array(z.string().min(1).max(50)).max(20).optional().describe("Tags added to people who register"),
  pitch_at_seconds: z.number().int().min(0).max(36000).nullable().optional().describe("The pitch moment for watch-time reports (null: the first offer's time)"),
};
type SettingsArgs = { [K in keyof typeof settingsArgs]?: z.infer<(typeof settingsArgs)[K]> };

/** The current settings with the passed ones changed. */
function applyChanges(cur: WebinarSettings, a: SettingsArgs) {
  const next: WebinarSettings = { ...cur };
  if (a.title !== undefined) next.title = a.title;
  if (a.description !== undefined) next.description = a.description;
  if (a.kind !== undefined) next.kind = a.kind;
  if (a.status !== undefined) next.status = a.status;
  if (a.video_url !== undefined) next.videoUrl = a.video_url;
  if (a.join_url !== undefined) next.joinUrl = a.join_url;
  if (a.duration_minutes !== undefined) next.durationMinutes = a.duration_minutes;
  if (a.timezone !== undefined) next.timezone = a.timezone;
  if (a.starts_at !== undefined) next.startsAt = a.starts_at ? zonedLocalToIso(a.starts_at, next.timezone || "Asia/Kolkata") : null;
  if (a.daily_times !== undefined) next.dailyTimes = a.daily_times;
  if (a.schedule) next.schedule = { ...(cur.schedule as object), ...a.schedule } as WebinarSettings["schedule"];
  if (a.room) next.room = { ...(cur.room as object), ...a.room } as WebinarSettings["room"];
  if (a.moments !== undefined) next.interactions = a.moments as WebinarSettings["interactions"];
  if (a.reminders) {
    const curR = (cur.reminders ?? {}) as Record<string, { enabled: boolean; subject: string; body: string }>;
    const merged = { ...curR };
    for (const [k, v] of Object.entries(a.reminders)) merged[k] = { enabled: v.enabled, subject: v.subject ?? curR[k]?.subject ?? "", body: v.body ?? curR[k]?.body ?? "" };
    next.reminders = merged;
  }
  if (a.replay_hours !== undefined) next.replayHours = a.replay_hours;
  if (a.tags !== undefined) next.tags = a.tags;
  if (a.pitch_at_seconds !== undefined) next.pitchAtSeconds = a.pitch_at_seconds;
  const password = a.password === undefined ? { passwordMode: "keep" as const } : a.password === null ? { passwordMode: "clear" as const } : { passwordMode: "set" as const, password: a.password };
  return { ...next, ...password };
}

export function webinarManageTools(tool: ToolFn, ctx: McpCtx) {
  const account = async (sub: string | undefined, admin?: string) => {
    const a = await ctx.account(sub);
    requireModuleAccess(a, "webinars", admin ? { admin } : {});
    return a;
  };
  type Tx = Parameters<Parameters<McpCtx["as"]>[0]>[0];
  const mustWebinar = async (tx: Tx, sub: string, id: string) => {
    const w = await getWebinar(tx, sub, id);
    if (!w) throw new UserFacingError("No webinar with that id in this account.");
    return w;
  };
  const links = (sub: string, id: string) => ({ editorUrl: `${ctx.origin}/s/${sub}/webinars/${id}`, registrationUrl: `${ctx.origin}/w/${id}`, joinLink: `${ctx.origin}/w/join/${id}` });
  const describe = (sub: string, w: Awaited<ReturnType<typeof getWebinar>> & object) => {
    const { interactions, ...s } = webinarSettings(w);
    return { id: w.id, ...s, moments: interactions, hasPassword: Boolean(w.passwordHash), youtubeLive: Boolean(parseYouTubeLive(w.youtube)), ...links(sub, w.id) };
  };

  tool(
    "get_webinar",
    "Every setting of one webinar, as the editor shows it: kind, status, video/stream and Zoom/Meet links, time zone, live start or evergreen schedule, room, timed moments (scripted chat, offers, polls, handouts, announcements), reminder emails, replay, tags, pitch time, and its links (editor, registration page, tracked join link).",
    { ...subArg, webinar_id: z.uuid() },
    async ({ sub_account_id, webinar_id }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      return describe(sub, await ctx.as((tx) => mustWebinar(tx, sub, webinar_id)));
    },
    { readOnly: true },
  );

  tool(
    "create_webinar",
    "Create a webinar (a draft, evergreen at 11:00 and 19:00 daily unless set otherwise). Any setting of update_webinar can be passed too. Its registration page is /w/<id>; publish (status published) to open registration.",
    { ...subArg, ...settingsArgs, title: z.string().min(1).max(200) },
    async (args) => {
      const a = await account(args.sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const id = await createWebinar(tx, a.scope, args.title);
        const { sub_account_id: _s, title: _t, ...rest } = args;
        const w = await mustWebinar(tx, sub, id);
        if (Object.values(rest).some((v) => v !== undefined)) {
          await updateWebinar(tx, sub, id, applyChanges(webinarSettings(w), rest));
          return describe(sub, await mustWebinar(tx, sub, id));
        }
        return describe(sub, w);
      });
    },
  );

  tool(
    "update_webinar",
    "Change a webinar's settings; only what's passed changes (schedule, room and reminders merge field by field, moments replace the list). Same checks as the editor: a live webinar needs starts_at, an evergreen one a session time, publishing needs a video or stream link (or Zoom/Meet link for live), moments must fall within the duration.",
    { ...subArg, webinar_id: z.uuid(), ...settingsArgs },
    async (args) => {
      const a = await account(args.sub_account_id);
      const sub = a.scope.subAccountId;
      const { sub_account_id: _s, webinar_id, ...rest } = args;
      return ctx.as(async (tx) => {
        const w = await mustWebinar(tx, sub, webinar_id);
        await updateWebinar(tx, sub, webinar_id, applyChanges(webinarSettings(w), rest));
        return describe(sub, await mustWebinar(tx, sub, webinar_id));
      });
    },
  );

  tool(
    "delete_webinar",
    "Delete a webinar for good, with its registrations, questions and chat. Contacts and their tags stay. Only when the user clearly asks.",
    { ...subArg, webinar_id: z.uuid() },
    async ({ sub_account_id, webinar_id }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const w = await mustWebinar(tx, sub, webinar_id);
        await deleteWebinar(tx, sub, webinar_id);
        if (await getWebinar(tx, sub, webinar_id)) throw new UserFacingError("Your role doesn't allow deleting this webinar.");
        return { ok: true, deleted: { id: w.id, title: w.title } };
      });
    },
    { destructive: true },
  );

  tool(
    "copy_webinar_as_evergreen",
    "After a live session has ended: a new evergreen webinar (draft) that replays the recording with the live chat as scripted chat and the offers, polls and handouts at the times they were shown. Set its video link (the recording) and schedule with update_webinar, then publish.",
    { ...subArg, webinar_id: z.uuid() },
    async ({ sub_account_id, webinar_id }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => describe(sub, await mustWebinar(tx, sub, await createEvergreenCopy(tx, a.scope, webinar_id))));
    },
  );

  tool(
    "list_webinar_questions",
    "Questions attendees asked in a webinar's room (newest first): who asked, when (session and second), the answer if any, and whether it's hidden.",
    { ...subArg, webinar_id: z.uuid() },
    async ({ sub_account_id, webinar_id }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        await mustWebinar(tx, sub, webinar_id);
        return (await listQuestions(tx, webinar_id)).map((q) => ({ ...q, sessionAt: iso(q.sessionAt), createdAt: iso(q.createdAt) }));
      });
    },
    { readOnly: true },
  );

  tool(
    "answer_webinar_question",
    'Answer an attendee\'s question (they see it in the room; "" removes the answer) and/or hide or show it. question_id from list_webinar_questions.',
    { ...subArg, question_id: z.uuid(), answer: z.string().max(2000).optional(), hidden: z.boolean().optional() },
    async ({ sub_account_id, question_id, answer, hidden }) => {
      if (answer === undefined && hidden === undefined) throw new UserFacingError("Pass answer, hidden or both.");
      const a = await account(sub_account_id);
      await ctx.as((tx) => answerQuestion(tx, a.scope.subAccountId, question_id, { answer, hidden }, a.scope.userId));
      return { ok: true };
    },
  );

  tool(
    "get_webinar_live",
    "A live webinar's host console: status (idle, live, ended), minutes in, what's showing (offer, poll, handouts, announcement), chat mode, viewers online, registered count, the prepared moments, poll votes, the live chat (newest last, up to `messages`) and attendees with who's online.",
    { ...subArg, webinar_id: z.uuid(), messages: z.number().int().min(0).max(500).default(100) },
    async ({ sub_account_id, webinar_id, messages }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const c = await liveConsole(tx, sub, webinar_id);
        if (!c) throw new UserFacingError("No webinar with that id in this account.");
        if (c.webinar.kind !== "live") throw new UserFacingError("This is an evergreen webinar; it runs by itself (see get_webinar_analytics).");
        const { log: _log, ...state } = c.state;
        return {
          title: c.webinar.title,
          startsAt: iso(c.webinar.startsAt),
          state,
          elapsedSeconds: c.elapsed,
          viewers: c.viewers,
          registered: c.registered,
          moments: c.moments,
          votes: c.votes,
          messages: c.messages.slice(-messages).map((m) => ({ ...m, createdAt: iso(m.createdAt) })),
          attendees: await liveAttendees(tx, webinar_id),
        };
      });
    },
    { readOnly: true },
  );

  tool(
    "webinar_host_action",
    "Run the live session from the host console. op: start (go live: the room switches to the stream) and end; offer / poll (id of a prepared moment, null hides it); handout (id: shares it); announce (text, null removes it); chat (mode on, questions or off); mute (registration_id, muted); say (body, reply_to message id, private: only that attendee sees the reply); flag (message id, field pinned/highlighted/hidden, value). Attendees see every action at once: start, end and messages only when the user clearly asks. Going live or ending also switches the YouTube broadcast when it was made here.",
    {
      ...subArg,
      webinar_id: z.uuid(),
      op: z.enum(["start", "end", "offer", "poll", "handout", "announce", "chat", "mute", "say", "flag"]),
      id: z.string().max(40).nullable().optional().describe("offer, poll, handout: the moment id; flag: the message id"),
      text: z.string().max(300).nullable().optional().describe("announce"),
      mode: z.enum(["on", "questions", "off"]).optional().describe("chat"),
      registration_id: z.uuid().optional().describe("mute"),
      muted: z.boolean().optional().describe("mute"),
      body: z.string().max(1000).optional().describe("say"),
      reply_to: z.uuid().nullable().optional().describe("say"),
      private: z.boolean().optional().describe("say"),
      field: z.enum(["pinned", "highlighted", "hidden"]).optional().describe("flag"),
      value: z.boolean().optional().describe("flag"),
    },
    async (args) => {
      const a = await account(args.sub_account_id);
      const sub = a.scope.subAccountId;
      const action = {
        start: { op: "start" },
        end: { op: "end" },
        offer: { op: "offer", id: args.id ?? null },
        poll: { op: "poll", id: args.id ?? null },
        handout: { op: "handout", id: args.id },
        announce: { op: "announce", text: args.text ?? null },
        chat: { op: "chat", mode: args.mode },
        mute: { op: "mute", registrationId: args.registration_id, muted: args.muted ?? true },
        say: { op: "say", body: args.body, replyTo: args.reply_to ?? null, private: args.private ?? false },
        flag: { op: "flag", id: args.id, field: args.field, value: args.value ?? true },
      }[args.op] as HostAction;
      await ctx.as((tx) => runHostAction(tx, { subAccountId: sub, userId: a.scope.userId }, args.webinar_id, action));
      if (action.op !== "start" && action.op !== "end") return { ok: true };
      // Same as the console: the YouTube broadcast follows when it was made here (best effort, a warning otherwise).
      const warning = await ctx.as(async (tx) => {
        const live = parseYouTubeLive((await getWebinar(tx, sub, args.webinar_id))?.youtube);
        if (!live || !(await youtubeConnection(tx, sub))) return null;
        try {
          await transitionYouTubeLive(tx, sub, live, action.op === "start" ? "live" : "complete");
          return null;
        } catch (e) {
          return `YouTube said: ${e instanceof UserFacingError ? e.message : "something went wrong"}${action.op === "start" ? " The host can also press Go Live in YouTube Studio." : ""}`;
        }
      });
      return { ok: true, status: action.op === "start" ? "live" : "ended", ...(warning ? { warning } : {}) };
    },
  );

  tool(
    "get_webinar_youtube",
    "Admins: whether YouTube is connected for the account, and for a live webinar the YouTube live stream made here (watch link, Studio link, server addresses) and whether YouTube is receiving the encoder. The stream key itself is shown only in the app (Setup tab).",
    { ...subArg, webinar_id: z.uuid() },
    async ({ sub_account_id, webinar_id }) => {
      const a = await account(sub_account_id, "Only admins can see the YouTube stream.");
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const w = await mustWebinar(tx, sub, webinar_id);
        const live = parseYouTubeLive(w.youtube);
        const conn = await youtubeConnection(tx, sub);
        const base = { connected: Boolean(conn), channel: conn?.channelTitle ?? null, connectUrl: `${ctx.origin}/s/${sub}/webinars/${webinar_id}` };
        if (!live) return { ...base, live: null, status: null };
        const { streamKey: _key, ...details } = youtubeLiveDetails(live);
        return { ...base, live: details, status: conn ? await youtubeStreamStatus(tx, sub, live).catch(() => null) : null };
      });
    },
    { readOnly: true },
  );

  tool(
    "create_webinar_youtube_live",
    "For a live webinar, with YouTube connected (Connect YouTube on the webinar's Setup tab): creates the YouTube live broadcast and stream for its date and fills in the stream link. The host streams to it from OBS or similar (server and key on the Setup tab).",
    { ...subArg, webinar_id: z.uuid() },
    async ({ sub_account_id, webinar_id }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        await createYouTubeLive(tx, sub, webinar_id);
        const live = parseYouTubeLive((await mustWebinar(tx, sub, webinar_id)).youtube);
        const details = live ? youtubeLiveDetails(live) : null;
        return { ok: true, watchUrl: details?.watchUrl ?? null, studioUrl: details?.studioUrl ?? null, message: "Your YouTube live stream is ready. The stream link is filled in." };
      });
    },
  );

  tool(
    "disconnect_youtube",
    "Disconnect the client account's YouTube channel: its saved sign-in is deleted (and revoked at Google), and every webinar's stored YouTube broadcast details are cleared, with its Video link when that was the broadcast's link. Live streams already made stay on the channel. Only when the user clearly asks.",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        if (!(await youtubeConnection(tx, sub))) throw new UserFacingError("YouTube isn't connected in this account.");
        await disconnectYouTube(tx, sub);
        if (await youtubeConnection(tx, sub)) throw new UserFacingError("Your role doesn't allow disconnecting YouTube here.");
        return { ok: true };
      });
    },
    { destructive: true },
  );
}
