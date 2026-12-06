/**
 * Live webinars (WebinarJam-style): the host console and the attendee's live feed. The stream
 * itself is the host's YouTube Live (free); chat, Q&A, offers, polls and handouts run here.
 */
import { contacts, profiles, webinarLiveMessages, webinarPollVotes, webinarRegistrations, webinars, type UserTx } from "@asr/db";
import { and, asc, desc, eq, gt, sql } from "drizzle-orm";
import { z } from "zod";
import { isPermissionDenied, UserFacingError } from "./errors";
import { parseInteractions, parseRoomSettings } from "./webinar-interactions";
import { EMPTY_LIVE_STATE, liveElapsed, parseLiveState, replicaMoments, type LiveState } from "./webinar-live-state";
import { verifyRoomToken, webinarMoments } from "./webinars";

const denied = (e: unknown): never => {
  if (isPermissionDenied(e)) throw new UserFacingError("Only admins can run the live webinar.");
  throw e;
};
const one = async <T>(tx: UserTx, q: ReturnType<typeof sql>) => (await tx.execute<{ r: T }>(sql`select ${q} as r`))[0]?.r ?? null;

// ── Host console ─────────────────────────────────────────────────────────────────────────

/** Everything the host console shows: the webinar, what's on screen, chat, questions, people in the room and poll results. */
export async function liveConsole(tx: UserTx, subAccountId: string, webinarId: string) {
  const [w] = await tx.select().from(webinars).where(and(eq(webinars.subAccountId, subAccountId), eq(webinars.id, webinarId)));
  if (!w) return null;
  const sessionAt = w.startsAt;
  const state = parseLiveState(w.liveState);
  const messages = sessionAt
    ? await tx
        .select({
          id: webinarLiveMessages.id,
          name: webinarLiveMessages.authorName,
          kind: webinarLiveMessages.kind,
          body: webinarLiveMessages.body,
          host: sql<boolean>`${webinarLiveMessages.authorUserId} is not null`,
          registrationId: webinarLiveMessages.registrationId,
          replyTo: webinarLiveMessages.replyTo,
          private: webinarLiveMessages.private,
          pinned: webinarLiveMessages.pinned,
          highlighted: webinarLiveMessages.highlighted,
          hidden: webinarLiveMessages.hidden,
          createdAt: webinarLiveMessages.createdAt,
        })
        .from(webinarLiveMessages)
        .where(and(eq(webinarLiveMessages.webinarId, webinarId), eq(webinarLiveMessages.sessionAt, sessionAt)))
        .orderBy(asc(webinarLiveMessages.createdAt))
        .limit(2000)
    : [];
  const viewers = sessionAt
    ? ((await tx.select({ n: sql<number>`count(*)::int` }).from(webinarRegistrations).where(and(eq(webinarRegistrations.webinarId, webinarId), eq(webinarRegistrations.sessionAt, sessionAt), gt(webinarRegistrations.lastSeenAt, sql`now() - interval '75 seconds'`))))[0]?.n ?? 0)
    : 0;
  const registered = ((await tx.select({ n: sql<number>`count(*)::int` }).from(webinarRegistrations).where(eq(webinarRegistrations.webinarId, webinarId)))[0]?.n ?? 0);
  const votes = await tx.select({ pollId: webinarPollVotes.pollId, choice: webinarPollVotes.choice, n: sql<number>`count(*)::int` }).from(webinarPollVotes).where(eq(webinarPollVotes.webinarId, webinarId)).groupBy(webinarPollVotes.pollId, webinarPollVotes.choice);
  return { webinar: w, state, moments: webinarMoments(w), room: parseRoomSettings(w.room), messages, viewers, registered, votes, elapsed: liveElapsed(state) };
}

export const hostAction = z.discriminatedUnion("op", [
  z.object({ op: z.literal("start") }),
  z.object({ op: z.literal("end") }),
  z.object({ op: z.literal("offer"), id: z.string().max(40).nullable() }),
  z.object({ op: z.literal("poll"), id: z.string().max(40).nullable() }),
  z.object({ op: z.literal("handout"), id: z.string().max(40) }),
  z.object({ op: z.literal("announce"), text: z.string().trim().max(300).nullable() }),
  z.object({ op: z.literal("chat"), mode: z.enum(["on", "questions", "off"]) }),
  z.object({ op: z.literal("mute"), registrationId: z.string().uuid(), muted: z.boolean() }),
  z.object({ op: z.literal("say"), body: z.string().trim().min(1, "Type a message").max(1000), replyTo: z.string().uuid().nullable(), private: z.boolean() }),
  z.object({ op: z.literal("flag"), id: z.string().uuid(), field: z.enum(["pinned", "highlighted", "hidden"]), value: z.boolean() }),
]);
export type HostAction = z.infer<typeof hostAction>;

/** One action from the host console. Showing things is logged (seconds from the start) for the replay. */
export async function runHostAction(tx: UserTx, scope: { subAccountId: string; userId: string }, webinarId: string, input: HostAction) {
  const a = hostAction.parse(input);
  const [w] = await tx.select().from(webinars).where(and(eq(webinars.subAccountId, scope.subAccountId), eq(webinars.id, webinarId)));
  if (!w) throw new UserFacingError("Webinar not found.");
  if (w.kind !== "live") throw new UserFacingError("This is an evergreen webinar; it runs by itself.");
  const prepared = parseInteractions(w.interactions);
  const state = parseLiveState(w.liveState);
  const at = liveElapsed(state);
  const save = async (next: LiveState) => {
    await tx.update(webinars).set({ liveState: next as unknown as Record<string, unknown> }).where(eq(webinars.id, webinarId)).catch(denied);
  };
  const needsLive = () => {
    if (state.status !== "live") throw new UserFacingError("Go live first.");
  };
  const exists = (id: string, type: string) => {
    if (!prepared.some((p) => p.id === id && p.type === type)) throw new UserFacingError(`That ${type} isn't in this webinar's moments.`);
  };

  switch (a.op) {
    case "start":
      if (!w.startsAt) throw new UserFacingError("Set the live session's date and time first.");
      if (state.status === "live") return;
      return save({ ...EMPTY_LIVE_STATE, chat: state.chat, muted: state.muted, status: "live", startedAt: new Date().toISOString() });
    case "end":
      if (state.status !== "live") return;
      return save({ ...state, status: "ended", endedAt: new Date().toISOString(), offerId: null, pollId: null, announcement: null, log: [...state.log, ...(state.offerId ? [{ at, kind: "offer" as const, id: null }] : []), ...(state.pollId ? [{ at, kind: "poll" as const, id: null }] : [])] });
    case "offer":
      needsLive();
      if (a.id) exists(a.id, "offer");
      return save({ ...state, offerId: a.id, log: [...state.log, { at, kind: "offer", id: a.id }] });
    case "poll":
      needsLive();
      if (a.id) exists(a.id, "poll");
      return save({ ...state, pollId: a.id, log: [...state.log, { at, kind: "poll", id: a.id }] });
    case "handout":
      needsLive();
      exists(a.id, "handout");
      if (state.handoutIds.includes(a.id)) return;
      return save({ ...state, handoutIds: [...state.handoutIds, a.id], log: [...state.log, { at, kind: "handout", id: a.id }] });
    case "announce":
      needsLive();
      return save({ ...state, announcement: a.text || null, log: [...state.log, { at, kind: "announcement", id: null, text: a.text || null }] });
    case "chat":
      return save({ ...state, chat: a.mode });
    case "mute":
      return save({ ...state, muted: a.muted ? [...new Set([...state.muted, a.registrationId])] : state.muted.filter((m) => m !== a.registrationId) });
    case "say": {
      if (!w.startsAt) throw new UserFacingError("Set the live session's date and time first.");
      const [p] = await tx.select({ name: sql<string>`coalesce(${profiles.fullName}, ${profiles.email}, 'Host')` }).from(profiles).where(eq(profiles.id, scope.userId));
      const room = parseRoomSettings(w.room);
      await tx
        .insert(webinarLiveMessages)
        .values({
          agencyId: w.agencyId,
          subAccountId: w.subAccountId,
          webinarId,
          sessionAt: w.startsAt,
          authorUserId: scope.userId,
          authorName: room.hostName || p?.name || "Host",
          kind: a.replyTo ? "answer" : "chat",
          body: a.body,
          replyTo: a.replyTo,
          private: Boolean(a.replyTo) && a.private,
        })
        .catch(denied);
      return;
    }
    case "flag":
      await tx
        .update(webinarLiveMessages)
        .set({ [a.field]: a.value })
        .where(and(eq(webinarLiveMessages.subAccountId, scope.subAccountId), eq(webinarLiveMessages.id, a.id)))
        .catch(denied);
      return;
  }
}

/** After a live session: a new evergreen webinar that replays it with the same chat, offers, polls and handouts. */
export async function createEvergreenCopy(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, webinarId: string) {
  const [w] = await tx.select().from(webinars).where(and(eq(webinars.subAccountId, scope.subAccountId), eq(webinars.id, webinarId)));
  if (!w || w.kind !== "live") throw new UserFacingError("Webinar not found.");
  const state = parseLiveState(w.liveState);
  if (state.status !== "ended" || !w.startsAt) throw new UserFacingError("End the live session first.");
  const chat = await tx
    .select({ name: webinarLiveMessages.authorName, body: webinarLiveMessages.body, host: sql<boolean>`${webinarLiveMessages.authorUserId} is not null`, created_at: sql<string>`${webinarLiveMessages.createdAt}::text` })
    .from(webinarLiveMessages)
    .where(and(eq(webinarLiveMessages.webinarId, webinarId), eq(webinarLiveMessages.sessionAt, w.startsAt), eq(webinarLiveMessages.kind, "chat"), eq(webinarLiveMessages.hidden, false)))
    .orderBy(asc(webinarLiveMessages.createdAt))
    .limit(2000);
  const moments = replicaMoments(state, parseInteractions(w.interactions), chat.map((c) => ({ ...c, created_at: new Date(c.created_at).toISOString() })));
  const minutes = state.endedAt && state.startedAt ? Math.min(600, Math.max(5, Math.ceil((Date.parse(state.endedAt) - Date.parse(state.startedAt)) / 60_000))) : w.durationMinutes;
  const [row] = await tx
    .insert(webinars)
    .values({
      agencyId: scope.agencyId,
      subAccountId: scope.subAccountId,
      title: `${w.title} (replay)`,
      description: w.description,
      kind: "evergreen",
      status: "draft",
      videoUrl: w.videoUrl,
      durationMinutes: minutes,
      timezone: w.timezone,
      dailyTimes: ["11:00", "19:00"],
      room: { ...parseRoomSettings(w.room), chat: "simulated" },
      interactions: moments.filter((m) => m.at <= minutes * 60) as unknown as Record<string, unknown>[],
      replayHours: w.replayHours,
      tags: w.tags,
      createdBy: scope.userId,
    })
    .returning({ id: webinars.id })
    .catch(denied);
  return row!.id;
}

/** People registered for the live session, with who's in the room now (for muting). */
export async function liveAttendees(tx: UserTx, webinarId: string) {
  return tx
    .select({
      id: webinarRegistrations.id,
      name: sql<string>`coalesce(nullif(trim(concat_ws(' ', ${contacts.firstName}, ${contacts.lastName})), ''), ${contacts.email}, 'Attendee')`,
      online: sql<boolean>`coalesce(${webinarRegistrations.lastSeenAt} > now() - interval '75 seconds', false)`,
    })
    .from(webinarRegistrations)
    .innerJoin(contacts, eq(contacts.id, webinarRegistrations.contactId))
    .where(eq(webinarRegistrations.webinarId, webinarId))
    .orderBy(desc(webinarRegistrations.lastSeenAt))
    .limit(500);
}

// ── Attendee (server, after checking the signed room link) ───────────────────────────────

export type LiveMessage = { id: string; name: string; kind: "chat" | "question" | "answer"; body: string; host: boolean; me: boolean; reply_to: string | null; private: boolean; pinned: boolean; highlighted: boolean; hidden: boolean; created_at: string };
/** `flags`: pinned / highlighted / hidden as they are now for each flagged message (messages themselves come once). */
export type LiveFeed = { state: LiveState; topic: string; now: string; viewers: number; messages: LiveMessage[]; flags: Record<string, { pinned: boolean; highlighted: boolean; hidden: boolean }> };

export async function liveFeed(tx: UserTx, token: string, after: string | null): Promise<LiveFeed | null> {
  const id = verifyRoomToken(token);
  if (!id) return null;
  const since = after && !Number.isNaN(Date.parse(after)) ? new Date(after).toISOString() : null;
  const r = await one<Omit<LiveFeed, "state"> & { state: unknown }>(tx, sql`app.webinar_live_feed(${id}, ${since}::timestamptz)`);
  return r ? { ...r, state: parseLiveState(r.state) } : null;
}

export async function livePost(tx: UserTx, token: string, body: string, kind: "chat" | "question") {
  const id = verifyRoomToken(token);
  if (!id) throw new UserFacingError("This link isn't valid.");
  const text = z.string().trim().min(1, "Type a message").max(1000).parse(body);
  try {
    const m = await one<string>(tx, sql`app.webinar_live_post(${id}, ${text}, ${kind})`);
    if (!m) throw new UserFacingError("You're sending messages very quickly. Please wait a moment.");
    return m;
  } catch (error) {
    const cause = (error as { cause?: { code?: string; message?: string } }).cause;
    // Muted by the host (questions too), or chat closed (questions still go to the host).
    if (cause?.code === "42501") throw new UserFacingError(cause.message === "chat off" ? "Chat is closed right now. You can still ask a question." : "You can't send messages in this webinar.");
    throw error;
  }
}
