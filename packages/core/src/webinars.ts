import { contacts, webinarLiveMessages, webinarPollVotes, webinarQuestions, webinarRegistrations, webinars, type UserTx } from "@asr/db";
import { clientOriginsForRun } from "./client-origin";
import { saveConversionTracking } from "./conversion-tracking";
import type { TrackingValues } from "./tracking";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { deliverMessage } from "./conversations";
import { youtubeId, youtubeLiveLinkError, youtubeWatchUrl } from "./course-video";
import { assertNoNewDriveVideo } from "./drive-video";
import { isPermissionDenied, UserFacingError } from "./errors";
import { storedPhone } from "./phone";
import type { TransportFactory } from "./messaging-providers";
import { safeHref } from "./page-schema";
import type { EmailPresentation } from "./email-layout";
import { fillReminder, interactionsInput, parseInteractions, parseReminderSettings, parseRoomSettings, REMINDER_KINDS, roomSettings, type Interaction, type PollMoment, type ReminderKey, type RoomSettings } from "./webinar-interactions";
import { parseLiveState, replicaMoments, type LiveState } from "./webinar-live-state";
import { cleanSchedule, isValidSession, type WebinarSchedule, type WebinarTiming } from "./webinar-schedule";

type Scope = { agencyId: string; subAccountId: string; userId: string };
const denied = (e: unknown): never => {
  if (isPermissionDenied(e)) throw new UserFacingError("Only admins can change webinars.");
  throw e;
};
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM");
const httpsUrl = z.string().trim().max(1000).refine((v) => v === "" || safeHref(v)?.startsWith("https://"), "Use a full https:// link");

export async function listWebinars(tx: UserTx, subAccountId: string) {
  return tx
    .select({
      id: webinars.id,
      title: webinars.title,
      kind: webinars.kind,
      status: webinars.status,
      startsAt: webinars.startsAt,
      dailyTimes: webinars.dailyTimes,
      timezone: webinars.timezone,
      registered: sql<number>`(select count(*)::int from ${webinarRegistrations} r where r.webinar_id = webinars.id)`,
      attended: sql<number>`(select count(*)::int from ${webinarRegistrations} r where r.webinar_id = webinars.id and r.attended_at is not null)`,
      clicked: sql<number>`(select count(*)::int from ${webinarRegistrations} r where r.webinar_id = webinars.id and r.offer_clicked_at is not null)`,
    })
    .from(webinars)
    .where(eq(webinars.subAccountId, subAccountId))
    .orderBy(desc(webinars.createdAt));
}

export async function getWebinar(tx: UserTx, subAccountId: string, id: string) {
  const [w] = await tx.select().from(webinars).where(and(eq(webinars.subAccountId, subAccountId), eq(webinars.id, id)));
  return w ?? null;
}

export async function createWebinar(tx: UserTx, scope: Scope, title: string) {
  try {
    const [row] = await tx
      .insert(webinars)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, title: z.string().trim().min(1, "Name the webinar").max(200).parse(title), dailyTimes: ["11:00", "19:00"], createdBy: scope.userId })
      .returning({ id: webinars.id });
    return row!.id;
  } catch (e) {
    return denied(e);
  }
}

const scheduleInput = z
  .object({
    weekdays: z.array(z.number().int().min(0).max(6)).max(7).default([]),
    specificDates: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}T([01]\d|2[0-3]):[0-5]\d$/, "Use a date and time")).max(100).default([]),
    blackoutDates: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date")).max(366).default([]),
    justInTime: z.object({ enabled: z.boolean(), everyMinutes: z.number().int() }).default({ enabled: false, everyMinutes: 15 }),
    instantWatch: z.boolean().default(false),
    sessionsShown: z.number().int().min(1).max(20).default(6),
  })
  .default({ weekdays: [], specificDates: [], blackoutDates: [], justInTime: { enabled: false, everyMinutes: 15 }, instantWatch: false, sessionsShown: 6 });

export const webinarInput = z
  .object({
    title: z.string().trim().min(1, "Name the webinar").max(200),
    description: z.string().trim().max(3000),
    kind: z.enum(["live", "evergreen"]),
    status: z.enum(["draft", "published"]),
    videoUrl: httpsUrl,
    /** Live on an outside platform: the Zoom / Meet / other link the tracked join link sends people to. */
    joinUrl: httpsUrl.default(""),
    durationMinutes: z.coerce.number().int().min(5).max(600),
    timezone: z.string().min(1),
    startsAt: z.string().nullable(),
    dailyTimes: z.array(hhmm).max(12),
    schedule: scheduleInput,
    room: roomSettings.default(roomSettings.parse({})),
    interactions: interactionsInput.default([]),
    reminders: z
      .record(z.string(), z.object({ enabled: z.boolean(), subject: z.string().trim().max(200), body: z.string().max(5000) }))
      .refine((r) => Object.keys(r).every((k) => REMINDER_KINDS.some((x) => x.key === k)), "Unknown reminder")
      .optional(),
    /** "keep" the current password, "set" a new one, or "clear" it. */
    passwordMode: z.enum(["keep", "set", "clear"]).default("keep"),
    password: z.string().max(100).default(""),
    replayHours: z.coerce.number().int().min(0).max(720),
    tags: z.array(z.string().trim().min(1).max(50)).max(20),
    /** The pitch moment in seconds (null: the first offer's time) for watch-time reports and automations. */
    pitchAtSeconds: z.preprocess((v) => (v === "" || v === undefined ? null : v), z.coerce.number().int().min(0).max(36000).nullable()).default(null),
  })
  .superRefine((v, ctx) => {
    if (v.kind === "live" && (!v.startsAt || Number.isNaN(Date.parse(v.startsAt)))) ctx.addIssue({ code: "custom", message: "Pick the date and time of the live session", path: ["startsAt"] });
    if (v.kind === "evergreen" && v.dailyTimes.length === 0 && v.schedule.specificDates.length === 0 && !v.schedule.instantWatch && !v.schedule.justInTime.enabled)
      ctx.addIssue({ code: "custom", message: "Add at least one session time, date, \"just in time\" or \"watch now\"", path: ["dailyTimes"] });
    if (v.kind === "live") {
      const bad = youtubeLiveLinkError(v.videoUrl);
      if (bad) ctx.addIssue({ code: "custom", message: bad, path: ["videoUrl"] });
    }
    if (v.status === "published" && !v.videoUrl && !(v.kind === "live" && v.joinUrl)) ctx.addIssue({ code: "custom", message: "Add the video or stream link (or, for a live webinar, the Zoom or Meet link) before publishing", path: ["videoUrl"] });
    if (v.pitchAtSeconds !== null && v.pitchAtSeconds > v.durationMinutes * 60) ctx.addIssue({ code: "custom", message: "The pitch time is after the end of the webinar", path: ["pitchAtSeconds"] });
    if (v.passwordMode === "set" && v.password.trim().length < 4) ctx.addIssue({ code: "custom", message: "Use a password of at least 4 characters", path: ["password"] });
    const ids = new Set<string>();
    for (const i of v.interactions) {
      if (ids.has(i.id)) ctx.addIssue({ code: "custom", message: "Two moments share an id", path: ["interactions"] });
      ids.add(i.id);
      if (i.at > v.durationMinutes * 60) ctx.addIssue({ code: "custom", message: `A ${i.type} is set after the end of the webinar`, path: ["interactions"] });
    }
  });

export const hashWebinarPassword = (password: string) => createHash("sha256").update(`webinar:${password.trim()}`).digest("hex");

export async function updateWebinar(tx: UserTx, subAccountId: string, id: string, input: z.input<typeof webinarInput>) {
  const d = webinarInput.parse(input);
  try {
    new Intl.DateTimeFormat("en", { timeZone: d.timezone });
  } catch {
    throw new UserFacingError("Unknown time zone");
  }
  // No new Google Drive videos (docs/FUNNELS.md "Videos for VSLs and webinars"); the one already saved can stay.
  if (d.videoUrl) {
    const [current] = await tx.select({ videoUrl: webinars.videoUrl }).from(webinars).where(and(eq(webinars.subAccountId, subAccountId), eq(webinars.id, id)));
    assertNoNewDriveVideo(d.videoUrl, [current?.videoUrl]);
  }
  await tx
    .update(webinars)
    .set({
      title: d.title,
      description: d.description || null,
      kind: d.kind,
      status: d.status,
      videoUrl: d.videoUrl || null,
      joinUrl: d.kind === "live" && d.joinUrl ? d.joinUrl : null,
      durationMinutes: d.durationMinutes,
      timezone: d.timezone,
      startsAt: d.kind === "live" && d.startsAt ? new Date(d.startsAt) : null,
      dailyTimes: [...new Set(d.dailyTimes)].sort(),
      schedule: cleanSchedule(d.schedule) as Record<string, unknown>,
      room: d.room as Record<string, unknown>,
      interactions: parseInteractions(d.interactions) as unknown as Record<string, unknown>[],
      ...(d.reminders ? { reminders: parseReminderSettings(d.reminders) as unknown as Record<string, unknown> } : {}),
      // The old single offer is now one of the timed moments.
      offer: null,
      ...(d.passwordMode === "set" ? { passwordHash: hashWebinarPassword(d.password) } : d.passwordMode === "clear" ? { passwordHash: null } : {}),
      replayHours: d.replayHours,
      tags: d.tags,
      pitchAtSeconds: d.pitchAtSeconds,
    })
    .where(and(eq(webinars.subAccountId, subAccountId), eq(webinars.id, id)))
    .catch(denied);
}

export type WebinarLiveLink = { webinarId: string; title: string; kind: string; liveLink: string | null; videoId: string | null; watchUrl: string | null };

function liveLinkOf(w: { id: string; title: string; kind: string; videoUrl: string | null }): WebinarLiveLink {
  const id = w.kind === "live" ? youtubeId(w.videoUrl) : null;
  return { webinarId: w.id, title: w.title, kind: w.kind, liveLink: w.kind === "live" ? w.videoUrl : null, videoId: id, watchUrl: id ? youtubeWatchUrl(id) : null };
}

/** A live webinar's YouTube live link (null when not set; evergreen webinars have none: they play their recording). */
export async function getWebinarLiveLink(tx: UserTx, subAccountId: string, id: string): Promise<WebinarLiveLink> {
  const [w] = await tx
    .select({ id: webinars.id, title: webinars.title, kind: webinars.kind, videoUrl: webinars.videoUrl })
    .from(webinars)
    .where(and(eq(webinars.subAccountId, subAccountId), eq(webinars.id, id)));
  if (!w) throw new UserFacingError("Webinar not found");
  return liveLinkOf(w);
}

/** Sets (or, with "", clears) a live webinar's YouTube live link: the watch page plays it. */
export async function setWebinarLiveLink(tx: UserTx, subAccountId: string, id: string, link: string): Promise<WebinarLiveLink> {
  const current = await getWebinarLiveLink(tx, subAccountId, id);
  if (current.kind !== "live") throw new UserFacingError("Only live webinars take a YouTube live link. An evergreen webinar plays its recording (its video link).");
  const v = link.trim();
  const bad = youtubeLiveLinkError(v);
  if (bad) throw new UserFacingError(bad);
  const rows = await tx
    .update(webinars)
    .set({ videoUrl: v || null, updatedAt: new Date() })
    .where(and(eq(webinars.subAccountId, subAccountId), eq(webinars.id, id)))
    .returning({ id: webinars.id, title: webinars.title, kind: webinars.kind, videoUrl: webinars.videoUrl })
    .catch(denied);
  if (!rows[0]) throw new UserFacingError("Only admins can change webinars.");
  return liveLinkOf(rows[0]);
}

/** The moments of a webinar, including an offer saved the old way (one offer at a minute). */
export function webinarMoments(w: { interactions: unknown; offer: { label: string; url: string; atMinute: number } | null }): Interaction[] {
  const list = parseInteractions(w.interactions);
  if (w.offer?.url && !list.some((i) => i.type === "offer")) list.push({ id: "legacy-offer", type: "offer", at: w.offer.atMinute * 60, title: "Ready for the next step?", buttonLabel: w.offer.label, url: w.offer.url });
  return list.sort((a, b) => a.at - b.at);
}

export async function deleteWebinar(tx: UserTx, subAccountId: string, id: string) {
  await tx.delete(webinars).where(and(eq(webinars.subAccountId, subAccountId), eq(webinars.id, id))).catch(denied);
}

export async function listRegistrations(tx: UserTx, webinarId: string) {
  return tx
    .select({
      id: webinarRegistrations.id,
      contactId: webinarRegistrations.contactId,
      sessionAt: webinarRegistrations.sessionAt,
      registeredAt: webinarRegistrations.registeredAt,
      attendedAt: webinarRegistrations.attendedAt,
      offerClickedAt: webinarRegistrations.offerClickedAt,
      handoutClickedAt: webinarRegistrations.handoutClickedAt,
      replayAt: webinarRegistrations.replayAt,
      watchSeconds: webinarRegistrations.watchSeconds,
      maxOffsetSeconds: webinarRegistrations.maxOffsetSeconds,
      viewerTimezone: webinarRegistrations.viewerTimezone,
      phone: contacts.phone,
      name: sql<string>`coalesce(nullif(trim(concat_ws(' ', ${contacts.firstName}, ${contacts.lastName})), ''), ${contacts.email}, 'Contact')`,
      email: contacts.email,
    })
    .from(webinarRegistrations)
    .innerJoin(contacts, eq(contacts.id, webinarRegistrations.contactId))
    .where(eq(webinarRegistrations.webinarId, webinarId))
    .orderBy(desc(webinarRegistrations.registeredAt))
    .limit(1000);
}

// ── Public (withService on the server) ──────────────────────────────────────────────────

export type PublicWebinar = WebinarTiming & { id: string; sub_account_id: string; title: string; description: string | null; status: string; business_name: string; branding: { primaryColor?: string } | null; hasPassword: boolean; host: string | null };

const one = async <T>(tx: UserTx, q: ReturnType<typeof sql>) => (await tx.execute<{ r: T }>(sql`select ${q} as r`))[0]?.r ?? null;

export async function getPublicWebinar(tx: UserTx, id: string): Promise<PublicWebinar | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const r = await one<Record<string, unknown>>(tx, sql`app.get_public_webinar(${id})`);
  if (!r) return null;
  return {
    id: r.id as string,
    sub_account_id: r.sub_account_id as string,
    title: r.title as string,
    description: r.description as string | null,
    kind: r.kind as string,
    status: r.status as string,
    durationMinutes: r.duration_minutes as number,
    timezone: r.timezone as string,
    startsAt: r.starts_at as string | null,
    dailyTimes: (r.daily_times as string[]) ?? [],
    schedule: cleanSchedule(r.schedule) as WebinarSchedule,
    replayHours: (r.replay_hours as number) ?? 24,
    hasPassword: Boolean(r.has_password),
    host: typeof r.host === "string" && r.host ? r.host : null,
    business_name: r.business_name as string,
    branding: r.branding as PublicWebinar["branding"],
  };
}

function roomKey() {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw) throw new Error("APP_ENCRYPTION_KEY is not set");
  return createHmac("sha256", Buffer.from(raw, "base64")).update("webinar-room").digest();
}
export const roomToken = (registrationId: string) => `${registrationId}.${createHmac("sha256", roomKey()).update(registrationId).digest("base64url").slice(0, 22)}`;
export function verifyRoomToken(token: string): string | null {
  const [id, sig] = token.split(".");
  if (!id || !sig || !/^[0-9a-f-]{36}$/i.test(id)) return null;
  const expected = roomToken(id).split(".")[1]!;
  return sig.length === expected.length && timingSafeEqual(Buffer.from(sig), Buffer.from(expected)) ? id : null;
}

export const registrationInput = z.object({
  name: z.string().trim().min(1, "Enter your name").max(120),
  email: z.string().trim().toLowerCase().pipe(z.email("Enter a valid email")),
  phone: z.string().trim().max(40).transform(storedPhone),
  sessionAt: z.iso.datetime({ offset: true }),
  password: z.string().max(100).default(""),
  timezone: z.string().max(60).default(""),
});

/** Registers a visitor; returns the signed room link token. */
export async function registerForWebinar(tx: UserTx, webinarId: string, input: z.input<typeof registrationInput>, origin: string, tracking: TrackingValues = {}) {
  const d = registrationInput.parse(input);
  const w = await getPublicWebinar(tx, webinarId);
  if (!w || w.status !== "published") throw new UserFacingError("This webinar isn't open for registration.");
  const at = new Date(d.sessionAt);
  if (!isValidSession(w, at)) throw new UserFacingError("That session isn't available any more. Please pick another.");
  const [first, ...rest] = d.name.split(/\s+/);
  if (w.hasPassword && !d.password.trim()) throw new UserFacingError("Enter the webinar password.");
  const tz = /^[A-Za-z_]+(\/[A-Za-z0-9_+-]+){0,2}$/.test(d.timezone) ? d.timezone : "";
  try {
    const id = await one<string>(
      tx,
      sql`app.register_webinar(${webinarId}, ${JSON.stringify({ first_name: first, last_name: rest.join(" "), email: d.email, phone: d.phone, timezone: tz })}::jsonb, ${at.toISOString()}::timestamptz, ${origin}, ${w.hasPassword ? hashWebinarPassword(d.password) : null})`,
    );
    await saveConversionTracking(tx, "webinar_registration", id!, tracking);
    return roomToken(id!);
  } catch (error) {
    if ((error as { cause?: { code?: string } }).cause?.code === "28P01") throw new UserFacingError("That password isn't right.");
    throw error;
  }
}

type RawRoom = {
  registration_id: string;
  session_at: string;
  attended_at: string | null;
  first_name: string | null;
  last_name: string | null;
  max_offset_seconds: number;
  votes: Record<string, number>;
  webinar: {
    id: string;
    title: string;
    description: string | null;
    kind: string;
    video_url: string | null;
    /** Held on an outside platform: the room page sends people through the tracked join link instead. */
    join_url?: string | null;
    duration_minutes: number;
    timezone: string;
    offer: { label: string; url: string; atMinute: number } | null;
    replay_hours: number;
    schedule: unknown;
    room: unknown;
    interactions: unknown;
    starts_at: string | null;
    daily_times: string[];
    live_state: unknown;
    live_topic: string;
    live_chat: { name: string; body: string; host: boolean; created_at: string }[];
    business_name: string;
    branding: { primaryColor?: string; logoUrl?: string } | null;
  };
};

export type WebinarRoom = Omit<RawRoom, "webinar"> & {
  webinar: Omit<RawRoom["webinar"], "schedule" | "room" | "interactions" | "offer" | "live_state" | "live_chat"> & { schedule: WebinarSchedule; room: RoomSettings; interactions: Interaction[]; live_state: LiveState };
};

/** The room for a signed link: the webinar's settings and moments, the attendee's name and poll answers. */
export async function webinarRoom(tx: UserTx, token: string): Promise<WebinarRoom | null> {
  const id = verifyRoomToken(token);
  const r = id ? await one<RawRoom>(tx, sql`app.webinar_room(${id})`) : null;
  if (!r) return null;
  const { schedule, room, interactions, offer, live_state, live_chat, ...w } = r.webinar;
  const live = parseLiveState(live_state);
  const prepared = webinarMoments({ interactions, offer });
  // A live webinar's replay shows what happened live: its chat, offers, polls and handouts at the same seconds.
  const moments = w.kind === "live" ? (live.status === "ended" ? replicaMoments(live, prepared, live_chat ?? []) : prepared) : prepared;
  return { ...r, webinar: { ...w, schedule: cleanSchedule(schedule), room: parseRoomSettings(room), interactions: moments, live_state: live } };
}

// ── Tracked join link (/w/join/<webinar>) ───────────────────────────────────────────────────

/** The join link for messages: with a registration, people go straight in; without one, they type their email first. */
export const webinarJoinPath = (webinarId: string, registrationId?: string | null) => `/w/join/${webinarId}${registrationId ? `?t=${roomToken(registrationId)}` : ""}`;

/** Held on Zoom / Meet by its funnel, but the link isn't added yet (and there's no video for our own room): people wait. */
export const awaitsJoinLink = (w: { kind: string; join_url?: string | null; video_url: string | null; room: unknown }) => w.kind === "live" && !w.join_url && !w.video_url && !!parseRoomSettings(w.room).outside;

/** `waiting`: the Zoom / Meet link isn't added yet; `url` is then the join link itself, to try again. */
export type JoinResult = { state: "early" | "open" | "ended" | "waiting"; url: string; sessionAt: string; token: string };

/**
 * Someone with a signed link (or the join cookie) opens the join page: logs attendance when the
 * session is open (fires "Attended a webinar") and says where to send them: the outside link, or our room.
 */
/**
 * `tracking` (the visitor's, from the request): saved on the registration if it has none yet (e.g.
 * registered by an automation) and applied to the contact, like a registration (T5).
 */
export async function joinWebinar(tx: UserTx, webinarId: string, token: string, tracking: Record<string, string> = {}): Promise<JoinResult | null> {
  const id = verifyRoomToken(token);
  if (!id || !/^[0-9a-f-]{36}$/i.test(webinarId)) return null;
  // No Zoom / Meet link yet: nobody can get in, so nobody is marked as attended.
  const room = await one<RawRoom>(tx, sql`app.webinar_room(${id})`);
  if (room && room.webinar.id === webinarId.toLowerCase() && awaitsJoinLink(room.webinar)) {
    if (Object.keys(tracking).length) await saveConversionTracking(tx, "webinar_registration", id, tracking);
    const status = parseLiveState(room.webinar.live_state).status;
    const over = status === "ended" || (status !== "live" && Date.now() > Date.parse(room.session_at) + room.webinar.duration_minutes * 60_000);
    return { state: over ? "ended" : "waiting", url: webinarJoinPath(webinarId, id), sessionAt: room.session_at, token };
  }
  const r = await one<{ state: JoinResult["state"]; join_url: string | null; session_at: string }>(tx, sql`app.webinar_join(${id}::uuid, ${webinarId}::uuid)`);
  if (!r) return null;
  if (Object.keys(tracking).length) await saveConversionTracking(tx, "webinar_registration", id, tracking);
  return { state: r.state, url: r.join_url ?? `/w/room/${token}`, sessionAt: r.session_at, token };
}

export const joinByEmailInput = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email("Enter a valid email")),
  name: z.string().trim().max(120).default(""),
  password: z.string().max(100).default(""),
});

/**
 * The email step for people without a link: their registration, or (live webinars) a new contact
 * and registration. `register` when there's nothing to join yet (evergreen: pick a session first).
 */
export async function joinWebinarByEmail(tx: UserTx, webinarId: string, input: z.input<typeof joinByEmailInput>, tracking: Record<string, string> = {}): Promise<JoinResult | { register: string }> {
  const d = joinByEmailInput.parse(input);
  if (!/^[0-9a-f-]{36}$/i.test(webinarId)) throw new UserFacingError("This webinar isn't available.");
  const [first, ...rest] = d.name.split(/\s+/);
  let id: string | null;
  try {
    id = await one<string>(
      tx,
      sql`app.webinar_join_by_email(${webinarId}::uuid, ${JSON.stringify({ email: d.email, first_name: first || null, last_name: rest.join(" ") || null })}::jsonb, ${d.password.trim() ? hashWebinarPassword(d.password) : null})`,
    );
  } catch (error) {
    const code = (error as { cause?: { code?: string } }).cause?.code;
    if (code === "28P01") throw new UserFacingError(d.password.trim() ? "That password isn't right." : "Enter the webinar password.");
    if (code === "P0002") throw new UserFacingError("This webinar isn't open right now.");
    throw error;
  }
  if (!id) return { register: `/w/${webinarId}` };
  const joined = await joinWebinar(tx, webinarId, roomToken(id), tracking);
  if (!joined) throw new UserFacingError("This webinar isn't available.");
  return joined;
}

export async function trackWebinar(tx: UserTx, token: string, event: "seen" | "offer" | "handout", offsetSeconds = 0) {
  const id = verifyRoomToken(token);
  if (id) await tx.execute(sql`select app.webinar_track(${id}, ${event}, ${Math.max(0, Math.floor(offsetSeconds))}::int)`);
}

/** An attendee answers a poll; returns the counts per option ({ "0": 12, "1": 5 }). */
export async function voteInPoll(tx: UserTx, token: string, pollId: string, choice: number) {
  const id = verifyRoomToken(token);
  if (!id || !/^[\w-]{4,40}$/.test(pollId) || !Number.isInteger(choice)) return null;
  return one<Record<string, number>>(tx, sql`app.webinar_vote(${id}, ${pollId}, ${choice}::int)`);
}

export async function askQuestion(tx: UserTx, token: string, body: string, atSecond: number) {
  const id = verifyRoomToken(token);
  const text = z.string().trim().min(1, "Type your question").max(1000).parse(body);
  if (!id) throw new UserFacingError("This link isn't valid.");
  const q = await one<string>(tx, sql`app.webinar_ask(${id}, ${text}, ${Math.max(0, Math.floor(atSecond))}::int)`);
  if (!q) throw new UserFacingError("You're sending messages very quickly. Please wait a moment.");
  return q;
}

export async function myQuestions(tx: UserTx, token: string) {
  const id = verifyRoomToken(token);
  if (!id) return [];
  return (await one<{ id: string; body: string; answer: string | null; at_second: number; created_at: string }[]>(tx, sql`app.webinar_my_questions(${id})`)) ?? [];
}

// ── Team: questions and analytics ───────────────────────────────────────────────────────

export async function listQuestions(tx: UserTx, webinarId: string) {
  return tx
    .select({
      id: webinarQuestions.id,
      body: webinarQuestions.body,
      answer: webinarQuestions.answer,
      atSecond: webinarQuestions.atSecond,
      sessionAt: webinarQuestions.sessionAt,
      hidden: webinarQuestions.hidden,
      createdAt: webinarQuestions.createdAt,
      name: sql<string>`coalesce(nullif(trim(concat_ws(' ', ${contacts.firstName}, ${contacts.lastName})), ''), ${contacts.email}, 'Attendee')`,
      email: contacts.email,
    })
    .from(webinarQuestions)
    .innerJoin(webinarRegistrations, eq(webinarRegistrations.id, webinarQuestions.registrationId))
    .innerJoin(contacts, eq(contacts.id, webinarRegistrations.contactId))
    .where(eq(webinarQuestions.webinarId, webinarId))
    .orderBy(desc(webinarQuestions.createdAt))
    .limit(500);
}

export async function answerQuestion(tx: UserTx, subAccountId: string, questionId: string, input: { answer?: string; hidden?: boolean }, userId: string) {
  const answer = input.answer === undefined ? undefined : z.string().trim().max(2000).parse(input.answer);
  const rows = await tx
    .update(webinarQuestions)
    .set({
      ...(answer !== undefined ? { answer: answer || null, answeredAt: answer ? new Date() : null, answeredBy: answer ? userId : null } : {}),
      ...(input.hidden !== undefined ? { hidden: input.hidden } : {}),
    })
    .where(and(eq(webinarQuestions.subAccountId, subAccountId), eq(webinarQuestions.id, questionId)))
    .returning({ id: webinarQuestions.id })
    .catch(denied);
  if (rows.length === 0) throw new UserFacingError("Question not found.");
}

/** Registrations, show-up, watch time, drop-off by minute, offer and handout clicks, poll results. */
export async function webinarAnalytics(tx: UserTx, subAccountId: string, webinarId: string) {
  return (await getWebinarWithAnalytics(tx, subAccountId, webinarId))?.analytics ?? null;
}

/** The webinar and its analytics, reading the webinar once (the webinar page needs both). */
export async function getWebinarWithAnalytics(tx: UserTx, subAccountId: string, webinarId: string) {
  const w = await getWebinar(tx, subAccountId, webinarId);
  if (!w) return null;
  return { webinar: w, analytics: await analyticsFor(tx, w) };
}

async function analyticsFor(tx: UserTx, w: NonNullable<Awaited<ReturnType<typeof getWebinar>>>) {
  const webinarId = w.id;
  const regs = await tx
    .select({ sessionAt: webinarRegistrations.sessionAt, registeredAt: webinarRegistrations.registeredAt, attendedAt: webinarRegistrations.attendedAt, offerClickedAt: webinarRegistrations.offerClickedAt, handoutClickedAt: webinarRegistrations.handoutClickedAt, replayAt: webinarRegistrations.replayAt, watchSeconds: webinarRegistrations.watchSeconds, maxOffsetSeconds: webinarRegistrations.maxOffsetSeconds })
    .from(webinarRegistrations)
    .where(eq(webinarRegistrations.webinarId, webinarId));
  const votes = await tx.select({ pollId: webinarPollVotes.pollId, choice: webinarPollVotes.choice, n: sql<number>`count(*)::int` }).from(webinarPollVotes).where(eq(webinarPollVotes.webinarId, webinarId)).groupBy(webinarPollVotes.pollId, webinarPollVotes.choice).orderBy(asc(webinarPollVotes.pollId));
  const questions = await tx.select({ n: sql<number>`count(*)::int`, open: sql<number>`count(*) filter (where answer is null and not hidden)::int` }).from(webinarQuestions).where(eq(webinarQuestions.webinarId, webinarId));
  const now = Date.now();
  const past = regs.filter((r) => r.sessionAt.getTime() < now);
  const attended = regs.filter((r) => r.attendedAt);
  const minutes = Math.max(1, w.durationMinutes);
  const step = minutes > 120 ? 5 : minutes > 60 ? 2 : 1;
  const dropOff: { minute: number; percent: number }[] = [];
  for (let m = 0; m <= minutes; m += step) dropOff.push({ minute: m, percent: attended.length ? Math.round((attended.filter((r) => r.maxOffsetSeconds >= m * 60).length / attended.length) * 100) : 0 });
  const byDay = new Map<string, number>();
  for (const r of regs) {
    const day = new Intl.DateTimeFormat("en-CA", { timeZone: w.timezone }).format(r.registeredAt);
    byDay.set(day, (byDay.get(day) ?? 0) + 1);
  }
  const polls = parseInteractions(w.interactions).filter((i): i is PollMoment => i.type === "poll");
  const halfway = (w.durationMinutes * 60) / 2;
  const sessions = new Map<string, { at: Date; registered: number; attended: number; clicked: number }>();
  for (const r of regs) {
    const k = r.sessionAt.toISOString();
    const e = sessions.get(k) ?? { at: r.sessionAt, registered: 0, attended: 0, clicked: 0 };
    e.registered += 1;
    if (r.attendedAt) e.attended += 1;
    if (r.offerClickedAt) e.clicked += 1;
    sessions.set(k, e);
  }
  const live =
    w.kind === "live"
      ? (
          await tx
            .select({ chat: sql<number>`count(*) filter (where kind = 'chat')::int`, questions: sql<number>`count(*) filter (where kind = 'question')::int` })
            .from(webinarLiveMessages)
            .where(eq(webinarLiveMessages.webinarId, webinarId))
        )[0] ?? { chat: 0, questions: 0 }
      : null;
  return {
    funnel: [
      { label: "Registered", value: past.length },
      { label: "Attended", value: attended.length },
      { label: "Watched half", value: attended.filter((r) => r.maxOffsetSeconds >= halfway).length },
      { label: "Clicked the offer", value: past.filter((r) => r.offerClickedAt).length },
    ],
    sessions: [...sessions.values()].sort((a, b) => b.at.getTime() - a.at.getTime()).slice(0, 15),
    live,
    registrations: regs.length,
    upcoming: regs.length - past.length,
    pastRegistrations: past.length,
    attended: attended.length,
    showRate: past.length ? Math.round((attended.length / past.length) * 100) : null,
    replayViewers: regs.filter((r) => r.replayAt).length,
    avgWatchMinutes: attended.length ? Math.round(attended.reduce((s, r) => s + r.watchSeconds, 0) / attended.length / 60) : 0,
    offerClicks: regs.filter((r) => r.offerClickedAt).length,
    offerRate: attended.length ? Math.round((regs.filter((r) => r.offerClickedAt).length / attended.length) * 100) : null,
    handoutClicks: regs.filter((r) => r.handoutClickedAt).length,
    questions: questions[0]?.n ?? 0,
    openQuestions: questions[0]?.open ?? 0,
    dropOff,
    byDay: [...byDay.entries()].sort().slice(-30).map(([day, n]) => ({ day, value: n })),
    polls: polls.map((p) => ({ id: p.id, question: p.question, options: p.options.map((label, i) => ({ label, votes: votes.find((v) => v.pollId === p.id && v.choice === i)?.n ?? 0 })) })),
  };
}

type Due = { registration_id: string; sub_account_id: string; contact_id: string; kind: "confirmation" | "24h" | "1h" | "15m" | "start" | "replay"; email: string; first_name: string | null; title: string; session_at: string | Date; timezone: string; origin: string | null; attended: boolean; viewer_timezone: string | null; settings: unknown };
type Runner = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;

/** Email text for a reminder in the viewer's time zone, from the webinar's settings (null: turned off). */
export function reminderEmail(r: Pick<Due, "kind" | "first_name" | "title" | "session_at" | "timezone" | "attended" | "viewer_timezone"> & { settings?: unknown }, link: string | null) {
  const tz = r.viewer_timezone || r.timezone;
  const fmt = (zone: string) => new Intl.DateTimeFormat("en-IN", { dateStyle: "full", timeStyle: "short", timeZone: zone }).format(new Date(r.session_at));
  let when: string;
  try {
    when = fmt(tz);
  } catch {
    when = fmt(r.timezone);
  }
  const key: ReminderKey = r.kind === "replay" ? (r.attended ? "replay_attended" : "replay_missed") : r.kind;
  const setting = parseReminderSettings(r.settings)[key];
  if (!setting.enabled) return null;
  const fields = { first_name: r.first_name || "there", webinar: r.title, date_time: when, link: link ?? "" };
  const parts = webinarWhen(r.session_at, tz);
  const presentation: EmailPresentation = {
    intro: `Hi ${fields.first_name},\n\n${r.title} is on your calendar.`,
    details: [
      { label: "Date", value: parts.date },
      { label: "Time", value: parts.time },
      ...(link ? [{ label: "Join link", value: link }] : []),
    ],
    button: link ? { label: "Join webinar", url: link } : null,
    signoff: "See you soon,",
  };
  return { subject: fillReminder(setting.subject, fields), body: fillReminder(setting.body, fields).replace(/\n{3,}/g, "\n\n").trim(), presentation };
}

function webinarWhen(at: string | Date, timezone: string) {
  let zone = timezone;
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
  } catch {
    zone = "Asia/Kolkata";
  }
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true, timeZone: zone })
      .formatToParts(new Date(at))
      .map((x) => [x.type, x.value]),
  );
  return {
    date: `${p.weekday}, ${p.day} ${p.month} ${p.year}`,
    time: `${p.hour}:${p.minute} ${String(p.dayPeriod ?? "").toLowerCase()} (${zone.replaceAll("_", " ")})`,
  };
}

/** Sends due reminder emails from the client's email account. */
export async function runWebinarReminders(run: Runner, deps: { transport?: TransportFactory } = {}) {
  // No-shows first: they start "Missed a webinar" automations.
  await run((tx) => tx.execute(sql`select app.webinar_mark_missed(200)`));
  // Viewers who stopped watching: watch fields on the contact, "left before the pitch".
  await run((tx) => tx.execute(sql`select app.webinar_watch_finalize(200)`));
  const due = await run((tx) => tx.execute<Due>(sql`select * from app.webinar_due_reminders(100)`));
  let sent = 0;
  // On the address they registered on while it's still the client's, else its working domain, else the app's.
  const originsFor = clientOriginsForRun(run);
  for (const r of due) {
    const origin = r.origin ? (await originsFor(r.sub_account_id, r.origin)).links : null;
    const link = origin ? `${origin}/w/room/${roomToken(r.registration_id)}` : null;
    const email = reminderEmail(r, link);
    await run(async (tx) => {
      await tx.execute(sql`select app.webinar_mark_reminder(${r.registration_id}, ${r.kind})`);
      if (!email) return; // turned off for this webinar
      const { subject, body, presentation } = email;
      const [m] = await tx.execute<{ id: string | null }>(sql`select app.queue_system_email(${r.sub_account_id}, ${r.contact_id}, ${subject}, ${body}) as id`);
      if (m?.id) {
        await deliverMessage(tx, { messageId: m.id, subAccountId: r.sub_account_id, channel: "email", to: r.email, subject, body, presentation }, deps);
        sent += 1;
      }
    });
  }
  return { due: due.length, sent };
}
