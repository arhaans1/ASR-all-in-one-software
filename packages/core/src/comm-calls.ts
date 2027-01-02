/**
 * Client calls, callbacks and voice notes (docs/COMM-HUB.md "Calls, callbacks and voice notes"; migrations 1460–1462).
 * Everything here runs as the signed-in person: reads go through row-level security and every change through an
 * app.comm_call_* / app.comm_*callback* function that checks them first. Calls are browser to browser (WebRTC); the
 * database only relays the two session descriptions and says who may call whom. No phone numbers anywhere.
 *
 * The one server step is the push right after the person's own write went through: `sendCallAlert` runs
 * app.comm_call_alert_claim with withService (app_service; see CLAUDE.md), which hands out each call, callback or voice
 * note once, with the one person's devices.
 */
import { type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { CHAT_FILE_MAX_BYTES, type CommKind } from "./comm-hub-client";
import {
  CALL_CANDIDATES_BATCH,
  CALL_RING_TIMEOUT_MS,
  callIceServers,
  cloudflareIceServers,
  CALL_DAYS,
  CALL_SDP_MAX,
  CALLBACK_NOTE_MAX,
  VOICE_NOTE_MAX_BYTES,
  VOICE_NOTE_MAX_MS,
  voiceNoteType,
  type CallAvailability,
  type CallbackCard,
  type CallbackStatus,
  type CallCandidate,
  type CallDay,
  type CallEndDetail,
  type CallEndReason,
  type CallInvite,
  type CallInvitee,
  type CallRoomPerson,
  type CallRecordingState,
  type CallRoomView,
  type Huddle,
  type CallRoomMessage,
  type CallRoomSignal,
  type CallRoomSync,
  type CallLogEntry,
  type CallSettings,
  type CallStatus,
  type CallView,
  type IceServer,
  type WorkspaceCall,
} from "./comm-calls-client";
import { call, friendly, pgHint, pgMessage, sentence } from "./comm-rpc";
import { ensureCommClientConversation, isChatUploadPath, type ChatFileStore, type CheckedChatFile } from "./comm-hub";
import { hasPgCode, UserFacingError } from "./errors";
import { deliverPushes, pushEnabled, pushIconsVia, type PushMessage, type PushTarget, type PushTransports } from "./push";
import type { NativeCallEnd, NativeCallPayload } from "./push-native";

export * from "./comm-calls-client";

// ── Settings and availability ────────────────────────────────────────────────────────────────────────────────────

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
export const callSettingsInput = z
  .object({
    agencyId: z.uuid(),
    userId: z.uuid(),
    enabled: z.boolean(),
    days: z.array(z.enum(CALL_DAYS)).min(1, "Pick the days you take calls.").max(7),
    from: z.string().regex(HHMM, "Pick a start time."),
    to: z.string().regex(HHMM, "Pick an end time."),
    timezone: z.string().trim().min(1, "Pick a time zone.").max(64),
  })
  .refine((v) => v.from < v.to, { message: "Office hours must end after they start.", path: ["to"] });
export type CallSettingsInput = z.input<typeof callSettingsInput>;

/** "Enable client voice calls" and office hours, for yourself (or, for the owner and team managers, a teammate). */
export async function saveCallSettings(tx: UserTx, input: CallSettingsInput): Promise<void> {
  const r = callSettingsInput.safeParse(input);
  if (!r.success) throw new UserFacingError(r.error.issues[0]?.message ?? "Check the office hours.");
  const v = r.data;
  await call(tx, sql`select app.comm_call_save_settings(${v.agencyId}::uuid, ${v.userId}::uuid, ${v.enabled}, ${`{${v.days.join(",")}}`}::text[], ${v.from}, ${v.to}, ${v.timezone}) as v`);
}

/** Online, Busy or Offline, for yourself. */
export async function setCallStatus(tx: UserTx, agencyId: string, status: CallStatus): Promise<void> {
  if (!["online", "busy", "offline"].includes(status)) throw new UserFacingError("Pick Online, Busy or Offline.");
  await call(tx, sql`select app.comm_call_set_status(${agencyId}::uuid, ${status}) as v`);
}

type SettingsRow = { user_id: string; enabled: boolean; days: string[]; from_time: string; to_time: string; timezone: string; status: CallStatus };
const toSettings = (r: SettingsRow): CallSettings => ({
  userId: r.user_id,
  enabled: r.enabled,
  days: r.days.filter((d): d is CallDay => (CALL_DAYS as readonly string[]).includes(d)).sort((a, b) => CALL_DAYS.indexOf(a) - CALL_DAYS.indexOf(b)),
  from: r.from_time,
  to: r.to_time,
  timezone: r.timezone,
  status: r.status,
});

/** Everyone's calling settings in the agency (the agency's own team reads them; RLS). Missing people have the defaults. */
export async function listCallSettings(tx: UserTx, agencyId: string): Promise<CallSettings[]> {
  const rows = await tx.execute<SettingsRow>(sql`
    select user_id, enabled, days, from_time, to_time, timezone, status from public.comm_call_settings where agency_id = ${agencyId}::uuid`);
  return [...rows].map(toSettings);
}

/** What the person sees next to "Call Account Manager" (null when they can't open the client's chat). */
export async function getCallAvailability(tx: UserTx, subAccountId: string): Promise<CallAvailability | null> {
  const v = await call<{ enabled: boolean; manager: { id: string; name: string } | null; state: CallAvailability["state"]; can_call: boolean; hours: CallAvailability["hours"]; people?: CallAvailability["people"] | null } | null>(
    tx,
    sql`select app.comm_call_availability(${subAccountId}::uuid) as v`,
  );
  if (!v) return null;
  return { enabled: v.enabled, manager: v.manager ?? null, state: v.state, canCall: !!v.can_call, hours: v.hours ?? null, people: v.people ?? [] };
}

// ── Calls ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A call that couldn't start because the other person isn't free (show the callback / voice note choices). */
export type CallStartResult = { ok: true; id: string } | { ok: false; unavailable: true; message: string };

function checkSdp(sdp: string, what: string) {
  if (typeof sdp !== "string" || !sdp.trim() || sdp.length > CALL_SDP_MAX || !sdp.startsWith("v=0")) throw new UserFacingError(`The ${what} couldn't start. Please try again.`);
}

async function starting(tx: UserTx, query: ReturnType<typeof sql>): Promise<CallStartResult> {
  try {
    // A savepoint, so "not available" leaves the person's transaction usable.
    const id = await tx.transaction(async (sp) => (await sp.execute<{ v: string }>(query))[0]!.v);
    return { ok: true, id };
  } catch (error) {
    if (hasPgCode(error, "P0001") && pgHint(error) === "unavailable") return { ok: false, unavailable: true, message: sentence(pgMessage(error)) };
    friendly(error);
  }
}

/**
 * A client calls one of the agency's people with their WebRTC offer: `calleeId` (someone with Client calls on for this
 * account; the database refuses anyone else), or their Account Manager when none was picked.
 */
export function startCall(tx: UserTx, subAccountId: string, offer: string, calleeId: string | null = null): Promise<CallStartResult> {
  checkSdp(offer, "call");
  return starting(tx, sql`select app.comm_call_start(${subAccountId}::uuid, ${offer}, ${calleeId}::uuid) as v`);
}

/** The team calls back the person who asked for a callback ("Call back now"). */
export function callBack(tx: UserTx, callbackId: string, offer: string): Promise<CallStartResult> {
  checkSdp(offer, "call");
  return starting(tx, sql`select app.comm_call_back(${callbackId}::uuid, ${offer}) as v`);
}

/** The team calls one of the client's people straight from the Client Hub. */
export function callClient(tx: UserTx, subAccountId: string, calleeId: string, offer: string): Promise<CallStartResult> {
  checkSdp(offer, "call");
  return starting(tx, sql`select app.comm_call_client(${subAccountId}::uuid, ${calleeId}::uuid, ${offer}) as v`);
}

type CallLogJson = {
  id: string; direction: CallLogEntry["direction"]; status: CallLogEntry["status"]; end_reason: CallEndReason | null;
  caller: { id: string; name: string }; callee: { id: string; name: string };
  created_at: string; answered_at: string | null; ended_at: string | null; duration_s: number | null;
};

/** The Calls tab: a client account's calls, newest first (the team sees them all; the client's people their own). */
export async function listCallLog(tx: UserTx, subAccountId: string, limit = 50): Promise<CallLogEntry[]> {
  const rows = await call<CallLogJson[] | null>(tx, sql`select app.comm_call_log(${subAccountId}::uuid, ${limit}::int) as v`);
  return (rows ?? []).map((c) => ({
    id: c.id,
    direction: c.direction,
    status: c.status,
    endReason: c.end_reason,
    caller: c.caller,
    callee: c.callee,
    createdAt: c.created_at,
    answeredAt: c.answered_at,
    endedAt: c.ended_at,
    durationS: c.duration_s,
  }));
}

type CallJson = {
  id: string; agency_id: string; sub_account_id: string; conversation_id: string; direction: CallView["direction"]; status: CallView["status"]; role: CallView["role"];
  caller: { id: string; name: string }; callee: { id: string; name: string }; client_name: string; callback_id: string | null;
  created_at: string; answered_at: string | null; ended_at: string | null; offer: string | null; answer: string | null;
  candidates?: CallCandidate[] | null; restart?: { seq: number; offer: string | null; answer: string | null } | null;
  end_reason?: CallEndReason | null; relayed?: boolean | null; room_id?: string | null;
};
const toCall = (c: CallJson): CallView => ({
  id: c.id,
  agencyId: c.agency_id,
  subAccountId: c.sub_account_id,
  conversationId: c.conversation_id,
  direction: c.direction,
  status: c.status,
  role: c.role,
  caller: c.caller,
  callee: c.callee,
  clientName: c.client_name,
  callbackId: c.callback_id,
  createdAt: c.created_at,
  answeredAt: c.answered_at,
  endedAt: c.ended_at,
  offer: c.offer,
  answer: c.answer,
  candidates: c.candidates ?? [],
  restart: c.restart ?? null,
  endReason: c.end_reason ?? null,
  relayed: c.relayed ?? null,
  roomId: c.room_id ?? null,
  recording: null,
});

/** One call as one of its two people sees it, or null. */
export async function getCall(tx: UserTx, callId: string): Promise<CallView | null> {
  const r = await call<{ c: CallJson | null; r: CallRecordingState | null }>(tx, sql`select jsonb_build_object('c', app.comm_call_get(${callId}::uuid), 'r', app.comm_recording_state(${callId}::uuid)) as v`);
  return r.c ? { ...toCall(r.c), recording: r.r } : null;
}

/** Calls ringing for the signed-in person now (newest first). */
export async function incomingCalls(tx: UserTx): Promise<CallView[]> {
  return (await call<CallJson[]>(tx, sql`select app.comm_call_incoming() as v`)).map(toCall);
}

/** The callee picks up with their answer. */
export async function answerCall(tx: UserTx, callId: string, answer: string): Promise<void> {
  checkSdp(answer, "call");
  await call(tx, sql`select app.comm_call_answer(${callId}::uuid, ${answer}) as v`);
}

/**
 * Declines, hangs up, or marks a ring nobody answered ('missed') or a connection that never came up or dropped
 * ('failed'); `detail` says why in more detail. Returns the call's status.
 */
export function endCall(tx: UserTx, callId: string, reason: "missed" | "failed" | null = null, detail: CallEndDetail | null = null): Promise<string> {
  return call<string>(tx, sql`select app.comm_call_end(${callId}::uuid, ${reason}, ${detail}) as v`);
}

export const callCandidatesInput = z
  .array(
    z.object({
      candidate: z.string().min(1).max(1000),
      sdpMid: z.string().max(64).nullish(),
      sdpMLineIndex: z.number().int().min(0).max(64).nullish(),
      usernameFragment: z.string().max(256).nullish(),
    }),
  )
  .min(1)
  .max(CALL_CANDIDATES_BATCH);

/** ICE candidates this side found after its description went out (trickle ICE). */
export async function addCallCandidates(tx: UserTx, callId: string, candidates: CallCandidate[]): Promise<void> {
  const list = callCandidatesInput.parse(candidates);
  await call(tx, sql`select app.comm_call_candidates(${callId}::uuid, ${JSON.stringify(list)}::jsonb) as v`);
}

/**
 * Reconnecting a dropped call (an ICE restart): the caller sends a new offer (seq null; returns its number), the
 * callee answers that number.
 */
export async function restartCall(tx: UserTx, callId: string, seq: number | null, sdp: string): Promise<number> {
  checkSdp(sdp, "call");
  return call<number>(tx, sql`select app.comm_call_restart(${callId}::uuid, ${seq}::int, ${sdp}) as v`);
}

/** The call's audio is flowing; records whether it went through a TURN relay. */
export async function callConnected(tx: UserTx, callId: string, relayed: boolean): Promise<void> {
  await call(tx, sql`select app.comm_call_connected(${callId}::uuid, ${relayed}) as v`);
}

// ── Calls with more people (docs/COMM-HUB.md "Group calls, huddles and team calls"; migration 1512) ──────────────────

/** A team call or an added person that rang (`invite` is its push), or why it couldn't. */
export type RingResult = { ok: true; room: string; invite: string } | { ok: false; message: string };
async function ringing(tx: UserTx, query: ReturnType<typeof sql>): Promise<RingResult> {
  const r = await starting(tx, query);
  if (!r.ok) return { ok: false, message: r.message };
  return { ok: true, ...(r.id as unknown as { room: string; invite: string }) };
}

/** Rings a teammate (both on the agency's own team). `session` is this page. */
export const startTeamCall = (tx: UserTx, agencyId: string, userId: string, session: string) =>
  ringing(tx, sql`select app.comm_room_start_direct(${agencyId}::uuid, ${userId}::uuid, ${session}::uuid) as v`);

/** Rings someone on your own client account (My team). Both must be the account's own people. */
export const startMyTeamCall = (tx: UserTx, subAccountId: string, userId: string, session: string) =>
  ringing(tx, sql`select app.comm_my_team_call(${subAccountId}::uuid, ${userId}::uuid, ${session}::uuid) as v`);

/** What ringing several people came to: the room and each ring (to push), or why it couldn't start. */
export type GroupRingResult = { ok: true; room: string; invites: string[] } | { ok: false; message: string };
/** Rings people on an internal workspace's team: one is a 1:1 call, several a group call (up to 6 people with you). */
export async function startWorkspaceCall(tx: UserTx, subAccountId: string, userIds: string[], session: string): Promise<GroupRingResult> {
  const r = await starting(tx, sql`select app.comm_workspace_call(${subAccountId}::uuid, ${`{${userIds.join(",")}}`}::uuid[], ${session}::uuid) as v`);
  return r.ok ? { ok: true, ...(r.id as unknown as { room: string; invites: string[] }) } : { ok: false, message: r.message };
}
/** An internal workspace's Calls tab: the calls and huddles this person was on or was rung for, newest first. */
export async function listWorkspaceCalls(tx: UserTx, subAccountId: string, limit = 50): Promise<WorkspaceCall[]> {
  type Row = { id: string; kind: WorkspaceCall["kind"]; started_by: string | null; created_at: string; ended_at: string | null; mine: string; duration_s: number | null; people: WorkspaceCall["people"] };
  const rows = await call<Row[]>(tx, sql`select app.comm_workspace_calls(${subAccountId}::uuid, ${limit}::int) as v`);
  return rows.map((c) => ({ id: c.id, kind: c.kind, startedBy: c.started_by, createdAt: c.created_at, endedAt: c.ended_at, mine: c.mine, durationS: c.duration_s, people: c.people }));
}

/** Your camera on or off on a My team or internal workspace call, for the others' screens. */
export const setRoomCamera = (tx: UserTx, roomId: string, session: string, on: boolean) => call<null>(tx, sql`select app.comm_room_camera(${roomId}::uuid, ${session}::uuid, ${on}) as v`);

/** Starts an internal chat's huddle, or joins the one that's on. Returns the room. */
export const joinHuddle = (tx: UserTx, conversationId: string, session: string) => call<string>(tx, sql`select app.comm_room_huddle_join(${conversationId}::uuid, ${session}::uuid) as v`);

/** An internal chat's live huddle, or null (also for anyone who can't read that chat). */
export async function getHuddle(tx: UserTx, conversationId: string): Promise<Huddle | null> {
  const h = await call<{ id: string; started_at: string; people: Huddle["people"]; mine: boolean } | null>(tx, sql`select app.comm_room_huddle(${conversationId}::uuid) as v`);
  return h ? { id: h.id, startedAt: h.started_at, people: h.people, mine: h.mine } : null;
}

/** Which live call: a client call (`callId`), or the conference it became. */
export type AddTo = { callId: string | null; roomId: string | null };
/** Whom the agency's side of a live client call can add: teammates (Client calls on or off), then the client's others. On an internal workspace's call: its team. */
export const listInvitees = (tx: UserTx, to: AddTo) => call<CallInvitee[]>(tx, sql`select app.comm_room_invitees(${to.callId}::uuid, ${to.roomId}::uuid) as v`);
/** Rings someone into a live client call (only the agency's side of it can), or an internal workspace's call (anyone on it can). */
export const addToCall = (tx: UserTx, to: AddTo, userId: string) => ringing(tx, sql`select app.comm_room_invite(${to.callId}::uuid, ${to.roomId}::uuid, ${userId}::uuid) as v`);

/** Rings into team calls and conferences for the signed-in person now (newest first). */
export async function incomingInvites(tx: UserTx): Promise<CallInvite[]> {
  const rows = await call<{ id: string; room_id: string; kind: CallInvite["kind"]; side: CallInvite["side"]; created_at: string; from: CallInvite["from"]; with: string | null }[]>(tx, sql`select app.comm_room_incoming() as v`);
  return rows.map((r) => ({ id: r.id, roomId: r.room_id, kind: r.kind, side: r.side, createdAt: r.created_at, from: r.from, with: r.with }));
}
/** Picks up a ring; returns the room. */
export const acceptInvite = (tx: UserTx, inviteId: string, session: string) => call<string>(tx, sql`select app.comm_room_accept(${inviteId}::uuid, ${session}::uuid) as v`);
/** Declines a ring that's still ringing; returns its state, or null when it isn't this person's. */
export const declineInvite = (tx: UserTx, inviteId: string) => call<string | null>(tx, sql`select app.comm_room_decline(${inviteId}::uuid) as v`);
/** A client call's two people bring their page onto the conference it became. */
export const joinRoom = (tx: UserTx, roomId: string, session: string) => call<null>(tx, sql`select app.comm_room_join(${roomId}::uuid, ${session}::uuid) as v`);
export const leaveRoom = (tx: UserTx, roomId: string, session: string) => call<null>(tx, sql`select app.comm_room_leave(${roomId}::uuid, ${session}::uuid) as v`);

export const roomSyncInput = z.object({
  session: z.uuid(),
  leave: z.boolean().default(false),
  muted: z.boolean().default(false),
  /** Messages this page has handled. */
  ack: z.array(z.number().int().positive()).max(200).default([]),
  messages: z
    .array(z.object({ to: z.uuid(), session: z.uuid(), payload: z.record(z.string(), z.unknown()) }))
    .max(50)
    .default([]),
});
type RoomJson = {
  ended?: boolean; moved?: boolean; answer?: string | null;
  id: string; kind: CallRoomView["kind"]; agency_id: string; sub_account_id: string | null; conversation_id: string; call_id: string | null; call_live: boolean;
  title: string | null; side: CallRoomView["side"]; can_add: boolean;
  people: (Omit<CallRoomPerson, "onCall"> & { on_call: boolean })[];
  signals: CallRoomSignal[];
};

/** One round for a page on a call: what it handled and has to say goes out, and it gets the call as it is now. */
export async function syncRoom(tx: UserTx, roomId: string, input: { session: string; muted: boolean; ack: number[]; messages: CallRoomMessage[] }): Promise<CallRoomSync> {
  const { r, rec } = await call<{ r: RoomJson | null; rec: CallRecordingState | null }>(tx, sql`
    with room as materialized (select app.comm_room_sync(${roomId}::uuid, ${input.session}::uuid, ${input.muted}, ${`{${input.ack.join(",")}}`}::bigint[]) as v)
    select jsonb_build_object('r', v, 'rec', case when v ->> 'kind' = 'conference' then app.comm_recording_state((v ->> 'call_id')::uuid) end) as v from room`);
  if (!r || r.ended || r.moved) return { on: false, moved: !!r?.moved, answer: r?.answer ?? null };
  if (input.messages.length) await call(tx, sql`select app.comm_room_signal(${roomId}::uuid, ${input.session}::uuid, ${JSON.stringify(input.messages)}::jsonb) as v`);
  return {
    on: true,
    signals: r.signals,
    room: {
      id: r.id, kind: r.kind, agencyId: r.agency_id, subAccountId: r.sub_account_id, conversationId: r.conversation_id, callId: r.call_id, callLive: r.call_live,
      title: r.title, side: r.side, canAdd: r.can_add,
      people: r.people.map(({ on_call, ...p }) => ({ ...p, onCall: on_call })),
      recording: rec,
    },
  };
}

/** How long Cloudflare's TURN credentials last (calls end after 4 hours; the server reuses one set for an hour). */
const CLOUDFLARE_TURN_TTL_S = 6 * 3600;
const CLOUDFLARE_TURN_REUSE_MS = 60 * 60_000;
let cloudflareCache: { key: string; at: number; servers: IceServer[] } | null = null;

/**
 * STUN and TURN addresses for a call. With Cloudflare's TURN key on the server (CLOUDFLARE_TURN_KEY_ID and
 * CLOUDFLARE_TURN_KEY_SECRET) it asks Cloudflare for short-lived credentials (reused for an hour, never the key itself);
 * otherwise, or if Cloudflare doesn't answer within 3 seconds, the fixed TURN settings or STUN alone (callIceServers).
 */
export async function callIceServersFor(
  env: { cloudflareKeyId?: string | null; cloudflareKeySecret?: string | null; url?: string | null; username?: string | null; credential?: string | null },
  fetchImpl: typeof fetch = fetch,
  now: number = Date.now(),
): Promise<IceServer[]> {
  const fallback = () => callIceServers({ url: env.url, username: env.username, credential: env.credential });
  const keyId = env.cloudflareKeyId?.trim();
  const secret = env.cloudflareKeySecret?.trim();
  if (!keyId || !secret) return fallback();
  if (cloudflareCache && cloudflareCache.key === keyId && now - cloudflareCache.at < CLOUDFLARE_TURN_REUSE_MS) return cloudflareCache.servers;
  try {
    const res = await fetchImpl(`https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`, {
      method: "POST",
      headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
      body: JSON.stringify({ ttl: CLOUDFLARE_TURN_TTL_S }),
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) throw new Error(`Cloudflare TURN answered ${res.status}`);
    const servers = cloudflareIceServers(await res.json());
    if (!servers.some((s) => (Array.isArray(s.urls) ? s.urls : [s.urls]).some((u) => /^turns?:/.test(u)))) throw new Error("Cloudflare TURN sent no TURN servers");
    cloudflareCache = { key: keyId, at: now, servers };
    return servers;
  } catch (error) {
    console.warn("[calls] Cloudflare TURN credentials", error instanceof Error ? error.message : error);
    return fallback();
  }
}

// ── Callbacks ────────────────────────────────────────────────────────────────────────────────────────────────────

export const callbackRequestInput = z.object({
  subAccountId: z.uuid(),
  preferredAt: z.iso.datetime({ offset: true, message: "Pick a time." }),
  note: z.string().max(CALLBACK_NOTE_MAX, `Keep the note under ${CALLBACK_NOTE_MAX} characters.`).default(""),
});

/** A client asks to be called back: a message in the chat's # General, with a live card under it. */
export async function requestCallback(tx: UserTx, input: z.input<typeof callbackRequestInput>): Promise<string> {
  const r = callbackRequestInput.safeParse(input);
  if (!r.success) throw new UserFacingError(r.error.issues[0]?.message ?? "Pick a time.");
  return call<string>(tx, sql`select app.comm_request_callback(${r.data.subAccountId}::uuid, ${r.data.preferredAt}::timestamptz, ${r.data.note}) as v`);
}

/** The team schedules, closes or reopens a callback; the person who asked can cancel their own. */
export async function updateCallback(tx: UserTx, callbackId: string, status: CallbackStatus, scheduledFor: string | null = null): Promise<void> {
  if (!["pending", "scheduled", "done", "cancelled"].includes(status)) throw new UserFacingError("That isn't a callback status.");
  if (status === "scheduled" && (!scheduledFor || Number.isNaN(Date.parse(scheduledFor)))) throw new UserFacingError("Pick a time.");
  await call(tx, sql`select app.comm_callback_update(${callbackId}::uuid, ${status}, ${status === "scheduled" ? scheduledFor : null}::timestamptz) as v`);
}

/** A conversation's callback cards (whoever reads the chat), newest first. */
export async function listCallbacks(tx: UserTx, conversationId: string): Promise<CallbackCard[]> {
  const rows = await call<{
    id: string; message_id: string; status: CallbackStatus; preferred_at: string; scheduled_for: string | null; note: string;
    requested_by: string | null; requester: string; assignee: string | null; done_at: string | null; done_by: string | null;
  }[]>(tx, sql`select app.comm_callback_cards(${conversationId}::uuid) as v`);
  const iso = (d: string | null) => (d == null ? null : new Date(d).toISOString());
  return rows.map((r) => ({
    id: r.id,
    messageId: r.message_id,
    status: r.status,
    preferredAt: iso(r.preferred_at)!,
    scheduledFor: iso(r.scheduled_for),
    note: r.note,
    requestedBy: r.requested_by,
    requesterName: r.requester,
    assigneeName: r.assignee,
    doneAt: iso(r.done_at),
    doneByName: r.done_by,
  }));
}

/** The client chat of an account and its # General, when the person can post there (for callbacks' and voice notes' messages). */
export async function clientChatGeneral(tx: UserTx, subAccountId: string): Promise<{ id: string; kind: CommKind; agencyId: string; subAccountId: string; topicId: string } | null> {
  const conv = await ensureCommClientConversation(tx, subAccountId);
  const [row] = await tx.execute<{ id: string; agency_id: string; topic_id: string; ok: boolean }>(sql`
    select c.id, c.agency_id, t.id as topic_id, app.comm_can_post(c.id) as ok
    from public.comm_conversations c join public.comm_topics t on t.conversation_id = c.id and t.is_default
    where c.id = ${conv}::uuid and c.kind = 'client'`);
  return row?.ok ? { id: row.id, kind: "client", agencyId: row.agency_id, subAccountId, topicId: row.topic_id } : null;
}

// ── Voice notes ──────────────────────────────────────────────────────────────────────────────────────────────────

/** A recording's real type from its bytes (WebM, MP4/M4A or Ogg), or null. */
export function sniffVoiceNote(data: Uint8Array): "audio/webm" | "audio/mp4" | "audio/ogg" | null {
  if (data.length < 12) return null;
  const ascii = (a: number, b: number) => String.fromCharCode(...data.subarray(a, b));
  if (data[0] === 0x1a && data[1] === 0x45 && data[2] === 0xdf && data[3] === 0xa3) {
    // EBML: a WebM (not a Matroska file of another kind).
    return ascii(0, Math.min(data.length, 64)).includes("webm") ? "audio/webm" : null;
  }
  if (ascii(0, 4) === "OggS") return "audio/ogg";
  if (ascii(4, 8) === "ftyp") return "audio/mp4";
  return null;
}

/** Where a voice note goes: the client account's private Library files, like the chat's documents. */
export function voiceNoteUploadTarget(conv: { kind: CommKind; subAccountId: string | null }, mime: string, id: string = crypto.randomUUID()) {
  const type = voiceNoteType(mime);
  if (!type) throw new UserFacingError("This browser records in a format we can't keep. Try Chrome, Safari or Firefox.");
  if (conv.kind !== "client" || !conv.subAccountId) throw new UserFacingError("Voice notes are for a client's chat.");
  return { bucket: "library" as const, path: `${conv.subAccountId}/chat/${id}.${type.ext}`, mime: type.mime };
}

export const voiceNoteFileInput = z.object({
  storage: z.enum(["supabase", "r2"]),
  path: z.string().min(1).max(300),
  mime: z.string().max(100),
  durationMs: z.number().int().min(0).max(VOICE_NOTE_MAX_MS + 5_000),
});
export type VoiceNoteFile = z.infer<typeof voiceNoteFileInput>;

/** Reads the uploaded recording back and checks it by its bytes (removing it if it's refused). */
export async function finishVoiceNote(store: ChatFileStore, conv: { id: string; kind: CommKind; agencyId: string; subAccountId: string | null }, file: VoiceNoteFile): Promise<CheckedChatFile> {
  if (!isChatUploadPath(conv, "library", file.path) || conv.kind !== "client") throw new UserFacingError("That recording isn't one of this chat's uploads.");
  try {
    const data = await store.read("library", file.storage, file.path, Math.min(VOICE_NOTE_MAX_BYTES, CHAT_FILE_MAX_BYTES));
    if (!data?.length) throw new UserFacingError("The recording didn't arrive, or is too long. Please record it again.");
    const mime = sniffVoiceNote(data);
    if (!mime || mime !== voiceNoteType(file.mime)?.mime) throw new UserFacingError("That isn't a recording we can keep.");
    const stamp = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }).format(new Date());
    return { bucket: "library", storage: file.storage, path: file.path, name: `Voice note ${stamp}.${voiceNoteType(mime)!.ext}`.replace(/[/\\]/g, "-"), mime, size: data.length, width: null, height: null };
  } catch (error) {
    await store.remove("library", file.storage, file.path);
    throw error;
  }
}

/** Marks the person's own just-sent message as a voice note (for the Account Manager's push). Null when it already was. */
export function recordVoiceNote(tx: UserTx, messageId: string, durationMs: number): Promise<string | null> {
  return call<string | null>(tx, sql`select app.comm_voice_note_record(${messageId}::uuid, ${Math.round(Math.max(0, Math.min(durationMs, VOICE_NOTE_MAX_MS)))}::int) as v`);
}

// ── Push right away (withService) ────────────────────────────────────────────────────────────────────────────────

type AlertRow = { user_id: string; title: string; body: string; link: string; tag: string; subs: PushTarget[] | null };
type RingRow = AlertRow & { status: string; end_reason: string | null; age_ms: number; missed_title: string; missed_body: string; missed_link: string };
type Run = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;

/** While a call rings, its push goes out again this often (each one alerts the phone again, like a ring). */
export const CALL_PUSH_REPEAT_MS = 2000;

/**
 * A phone with the app plays its notification's ring for about 28 seconds, so that goes out again only once it's over,
 * not every 2 seconds (each one would start the ring again). An app that rings by itself (CallKit, ConnectionService)
 * is told once, and once more when it should stop.
 */
export const NATIVE_CALL_REPEAT_MS = 28_000;
const phones = (subs: PushTarget[] | null) => (subs ?? []).filter((s) => "native" in s);
const browsers = (subs: PushTarget[] | null) => (subs ?? []).filter((s) => !("native" in s));

/** Sends one message to each device and records which ones worked (and which are gone). Returns how many worked. */
async function deliver(run: Run, subs: PushTarget[] | null, message: PushMessage, push: { ttl: number; urgency?: "high" | "normal" }, opts: PushTransports & { rung?: Set<string> }): Promise<number> {
  return (await deliverPushes(run, [{ subs, message, ...push }], opts)).sent;
}

/** A call's details for the phone app (NativeCallPayload), from what its push says. */
export function nativeCallPayload(row: { tag: string; title: string; link: string }, ringLeftMs: number, now = Date.now(), state?: NativeCallEnd): NativeCallPayload {
  return { v: 1, callId: row.tag.replace(/^call-/, ""), callerName: callerOf(row.title), url: row.link, expiresAt: new Date(now + Math.max(0, ringLeftMs)).toISOString(), ...(state ? { state } : {}) };
}
/** Who a ring's title is about: "Asha is calling" → "Asha"; "Asha is adding you to a call with Acme" → "Asha · Acme". */
const callerOf = (title: string) => title.replace(/ is (calling( you back)?|inviting you to a (group call|huddle))$/, "").replace(" is adding you to a call with ", " · ");

/**
 * Pushes an incoming call ("<Client> is calling"; `room`: a ring into a team call or conference; `voice`: the voice Account Manager), a callback request or a voice note to its one person's devices.
 * `run` is withService; call it only right after the person's own write went through. Never throws (push is a bonus).
 * A call's push goes out again every 2 seconds while it rings (for as long as the caller waits, 45 s), and once it
 * stops ringing a last push replaces it: "Missed call from …" when nobody answered, or quietly "Answered" /
 * "Declined" (closed at once) so the ring doesn't stay on the person's other devices.
 */
export async function sendCallAlert(
  run: Run,
  kind: "call" | "room" | "voice" | "callback" | "voice_note",
  id: string,
  opts: PushTransports & { sleep?: (ms: number) => Promise<void> } = {},
): Promise<{ sent: number }> {
  if (!pushEnabled()) return { sent: 0 };
  const ring = kind === "call" || kind === "room" || kind === "voice";
  try {
    const rows = [...(await run((tx) => tx.execute<AlertRow>(sql`select * from app.comm_call_alert_claim(${kind}, ${id}::uuid)`)))];
    // The agency's own icon, looked up once for the whole ring (the links stay on the same screens).
    const iconOf = rows.length ? await pushIconsVia(run, rows.map((r) => r.link)) : () => null;
    let sent = 0;
    const rung = new Set<string>();
    for (const r of rows) {
      // A ring only matters for a minute; it goes out at once.
      sent += await deliver(
        run,
        r.subs,
        { title: r.title, body: r.body, link: r.link, tag: r.tag, kind: ring ? "call" : null, icon: iconOf(r.link), call: ring ? nativeCallPayload(r, CALL_RING_TIMEOUT_MS) : null },
        ring ? { ttl: 60, urgency: "high" } : { ttl: 86_400 },
        { ...opts, rung },
      );
    }
    if (ring && rows.length) sent += await ringAgain(run, id, { ...opts, icon: iconOf(rows[0]!.link), rung });
    return { sent };
  } catch (error) {
    console.error("call push failed", error instanceof Error ? error.message : "error");
    return { sent: 0 };
  }
}

async function ringAgain(run: Run, id: string, opts: PushTransports & { sleep?: (ms: number) => Promise<void>; icon?: string | null; rung: Set<string> }): Promise<number> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let sent = 0;
  let nativeRings = 1;
  // At most 80 seconds: a ring the caller never ended expires after 60.
  for (let i = 0; i < 40; i++) {
    await sleep(CALL_PUSH_REPEAT_MS);
    const [r] = [...(await run((tx) => tx.execute<RingRow>(sql`select * from app.comm_call_ring_state(${id}::uuid)`)))];
    if (!r) return sent;
    if (r.status === "ringing") {
      if (r.age_ms <= CALL_RING_TIMEOUT_MS) {
        const again = r.age_ms >= nativeRings * NATIVE_CALL_REPEAT_MS;
        if (again) nativeRings++;
        const message: PushMessage = { title: r.title, body: r.body, link: r.link, tag: r.tag, kind: "call", icon: opts.icon, call: nativeCallPayload(r, CALL_RING_TIMEOUT_MS - r.age_ms) };
        sent += await deliver(run, [...browsers(r.subs), ...(again ? phones(r.subs).filter((p) => !opts.rung.has(p.id)) : [])], message, { ttl: 30, urgency: "high" }, opts);
      }
      continue;
    }
    const missed = r.status === "missed" || r.status === "cancelled";
    const call = nativeCallPayload(r, 0, Date.now(), r.status === "missed" || r.status === "cancelled" || r.status === "declined" ? r.status : "answered");
    const message: PushMessage = missed
      ? { title: r.missed_title, body: r.missed_body, link: r.missed_link, tag: r.tag, kind: "missed-call", icon: opts.icon, call }
      : { title: callerOf(r.title), body: r.status === "declined" ? "Declined" : "Answered", link: r.missed_link, tag: r.tag, kind: "call-ended", icon: opts.icon, call };
    sent += await deliver(run, r.subs, message, missed ? { ttl: 86_400 } : { ttl: 60, urgency: "high" }, opts);
    return sent;
  }
  return sent;
}
