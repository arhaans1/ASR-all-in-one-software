import { sql } from "drizzle-orm";
import { bigint, boolean, check, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { commAttachments, commConversations, commMessages } from "./comm-hub";
import { agencies, profiles, subAccounts } from "./tenancy";
import { voiceAgentCalls } from "./voice-agent";

/**
 * Communication Hub Phase C (docs/COMM-HUB.md "Calls, callbacks and voice notes"): in-app voice calls between a client
 * and their Account Manager, callback requests and voice notes. Reads go through row-level security; every write goes
 * through the app.comm_call_* functions (migration 1461). No phone numbers are kept anywhere: calls are browser to
 * browser (WebRTC).
 */

/** A teammate's calling settings in one agency: whether clients may call them, their office hours and their status. */
export const commCallSettings = pgTable(
  "comm_call_settings",
  {
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    /** "Enable client voice calls". */
    enabled: boolean("enabled").notNull().default(false),
    /** Office hours: the days ('mon'…'sun') and times (HH:MM, 24 h) on their own clock. */
    days: text("days").array().notNull().default(sql`'{mon,tue,wed,thu,fri}'::text[]`),
    fromTime: text("from_time").notNull().default("10:00"),
    toTime: text("to_time").notNull().default("19:00"),
    timezone: text("timezone").notNull().default("Asia/Kolkata"),
    /** Online, Busy or Offline (set by the person). */
    status: text("status").notNull().default("online"),
    statusChangedAt: timestamp("status_changed_at", { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.agencyId, t.userId] }),
    index("comm_call_settings_user_idx").on(t.userId),
    check("comm_call_settings_status_check", sql`${t.status} in ('online', 'busy', 'offline')`),
    check("comm_call_settings_days_check", sql`${t.days} <@ array['mon','tue','wed','thu','fri','sat','sun']::text[] and cardinality(${t.days}) between 1 and 7`),
    check("comm_call_settings_time_check", sql`${t.fromTime} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' and ${t.toTime} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' and ${t.fromTime} < ${t.toTime}`),
    check("comm_call_settings_timezone_check", sql`length(${t.timezone}) between 1 and 64`),
  ],
);

/** A callback a client asked for (from the call fallback), shown as a card under its # General message. */
export const commCallbacks = pgTable(
  "comm_callbacks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => commConversations.id, { onDelete: "cascade" }),
    messageId: uuid("message_id")
      .notNull()
      .references(() => commMessages.id, { onDelete: "cascade" }),
    requestedBy: uuid("requested_by").references(() => profiles.id, { onDelete: "set null" }),
    /** The Account Manager it's for (when there was one). */
    assigneeUserId: uuid("assignee_user_id").references(() => profiles.id, { onDelete: "set null" }),
    preferredAt: timestamp("preferred_at", { withTimezone: true }).notNull(),
    note: text("note").notNull().default(""),
    status: text("status").notNull().default("pending"),
    scheduledFor: timestamp("scheduled_for", { withTimezone: true }),
    doneAt: timestamp("done_at", { withTimezone: true }),
    doneBy: uuid("done_by").references(() => profiles.id, { onDelete: "set null" }),
    /** When the Account Manager's push went out (once). */
    alertedAt: timestamp("alerted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "comm_callbacks_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    uniqueIndex("comm_callbacks_message_key").on(t.messageId),
    index("comm_callbacks_conversation_idx").on(t.conversationId, t.createdAt),
    index("comm_callbacks_assignee_idx").on(t.assigneeUserId, t.status),
    check("comm_callbacks_status_check", sql`${t.status} in ('pending', 'scheduled', 'done', 'cancelled')`),
    check("comm_callbacks_note_check", sql`length(${t.note}) <= 500`),
    check("comm_callbacks_scheduled_check", sql`${t.status} <> 'scheduled' or ${t.scheduledFor} is not null`),
  ],
);

/** One voice call between a client and their Account Manager (either way: a callback rings the client). */
export const commCalls = pgTable(
  "comm_calls",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => commConversations.id, { onDelete: "cascade" }),
    callerUserId: uuid("caller_user_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    calleeUserId: uuid("callee_user_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    /** 'to_agency' (a client calls their Account Manager) or 'to_client' (the team calls back). */
    direction: text("direction").notNull(),
    callbackId: uuid("callback_id").references(() => commCallbacks.id, { onDelete: "set null" }),
    status: text("status").notNull().default("ringing"),
    answeredAt: timestamp("answered_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    endedBy: uuid("ended_by").references(() => profiles.id, { onDelete: "set null" }),
    /** When the callee's incoming-call push went out (once). */
    alertedAt: timestamp("alerted_at", { withTimezone: true }),
    /**
     * Why the call ended, in more detail than its status: hung_up, declined, cancelled, no_answer, no_route (never
     * connected), dropped (connection lost and didn't come back), page_closed or timed_out (left open 4 hours).
     */
    endReason: text("end_reason"),
    /** Whether the call's audio went through a TURN relay (set once it connected). */
    relayed: boolean("relayed"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "comm_calls_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    index("comm_calls_callee_idx").on(t.calleeUserId, t.status, t.createdAt),
    index("comm_calls_caller_idx").on(t.callerUserId, t.createdAt),
    index("comm_calls_sub_account_idx").on(t.subAccountId, t.createdAt),
    check("comm_calls_direction_check", sql`${t.direction} in ('to_agency', 'to_client')`),
    check("comm_calls_status_check", sql`${t.status} in ('ringing', 'accepted', 'declined', 'missed', 'cancelled', 'ended', 'failed')`),
    check("comm_calls_people_check", sql`${t.callerUserId} <> ${t.calleeUserId}`),
    check(
      "comm_calls_end_reason_check",
      sql`${t.endReason} is null or ${t.endReason} in ('hung_up', 'declined', 'cancelled', 'no_answer', 'no_route', 'dropped', 'page_closed', 'timed_out')`,
    ),
  ],
);

/**
 * A call's WebRTC session descriptions (the caller's offer, the callee's answer, each with its ICE candidates). Kept
 * apart from the call row (they hold network addresses, so they aren't audited) and removed when the call ends.
 */
export const commCallSignals = pgTable(
  "comm_call_signals",
  {
    callId: uuid("call_id")
      .primaryKey()
      .references(() => commCalls.id, { onDelete: "cascade" }),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    offerSdp: text("offer_sdp").notNull(),
    answerSdp: text("answer_sdp"),
    /** ICE candidates found after each side's description went out (trickle ICE), in order. */
    callerCandidates: jsonb("caller_candidates").notNull().default(sql`'[]'::jsonb`),
    calleeCandidates: jsonb("callee_candidates").notNull().default(sql`'[]'::jsonb`),
    /** Reconnecting after a network change: the caller's latest ICE-restart offer (numbered) and the callee's answer. */
    restartSeq: integer("restart_seq").notNull().default(0),
    restartOffer: text("restart_offer"),
    restartAnswer: text("restart_answer"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "comm_call_signals_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    check("comm_call_signals_size_check", sql`length(${t.offerSdp}) between 1 and 20000 and (${t.answerSdp} is null or length(${t.answerSdp}) between 1 and 20000)`),
    check(
      "comm_call_signals_restart_check",
      sql`(${t.restartOffer} is null or length(${t.restartOffer}) between 1 and 20000) and (${t.restartAnswer} is null or length(${t.restartAnswer}) between 1 and 20000)`,
    ),
    check(
      "comm_call_signals_candidates_check",
      sql`jsonb_typeof(${t.callerCandidates}) = 'array' and jsonb_array_length(${t.callerCandidates}) <= 200 and jsonb_typeof(${t.calleeCandidates}) = 'array' and jsonb_array_length(${t.calleeCandidates}) <= 200`,
    ),
  ],
);

/** A voice note recorded in the browser and sent in a client's chat (its audio is the message's attachment). */
export const commVoiceNotes = pgTable(
  "comm_voice_notes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => commConversations.id, { onDelete: "cascade" }),
    messageId: uuid("message_id")
      .notNull()
      .references(() => commMessages.id, { onDelete: "cascade" }),
    attachmentId: uuid("attachment_id")
      .notNull()
      .references(() => commAttachments.id, { onDelete: "cascade" }),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    /** The Account Manager it's for (when there was one). */
    forUserId: uuid("for_user_id").references(() => profiles.id, { onDelete: "set null" }),
    durationMs: integer("duration_ms").notNull().default(0),
    alertedAt: timestamp("alerted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "comm_voice_notes_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    uniqueIndex("comm_voice_notes_message_key").on(t.messageId),
    index("comm_voice_notes_conversation_idx").on(t.conversationId, t.createdAt),
    check("comm_voice_notes_duration_check", sql`${t.durationMs} between 0 and 600000`),
  ],
);

/**
 * A call with more than two possible people (docs/COMM-HUB.md "Group calls, huddles and team calls"), browser to browser
 * between every pair (a mesh, at most 6 people): `direct` is a 1:1 call between two teammates, `huddle` an open call in
 * the Internal Team or a group, `conference` a client call the team added people to. A conference belongs to the client
 * account and its 1:1 call; `group` is several of an internal workspace's team; the others are the agency's own (no client account) or a workspace's, and clients never see them.
 */
export const commCallRooms = pgTable(
  "comm_call_rooms",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    /** A conference's client account, or the account whose own people are on the call (Team Chat's "My team"). */
    subAccountId: uuid("sub_account_id"),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => commConversations.id, { onDelete: "cascade" }),
    /** direct (two people), huddle (a chat's drop-in), conference (a client call with more people), group (an internal workspace's call with several). */
    kind: text("kind").notNull(),
    /** The 1:1 client call a conference grew from: its two people keep their own connection while it's on. */
    callId: uuid("call_id").references(() => commCalls.id, { onDelete: "cascade" }),
    startedBy: uuid("started_by").references(() => profiles.id, { onDelete: "set null" }),
    /** Counts joins: in each pair, the later one offers. */
    joins: integer("joins").notNull().default(0),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "comm_call_rooms_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    uniqueIndex("comm_call_rooms_call_key").on(t.callId),
    uniqueIndex("comm_call_rooms_huddle_key").on(t.conversationId).where(sql`kind = 'huddle' and ended_at is null`),
    index("comm_call_rooms_conversation_idx").on(t.conversationId, t.createdAt),
    index("comm_call_rooms_sub_account_idx").on(t.subAccountId, t.createdAt),
    check("comm_call_rooms_kind_check", sql`${t.kind} in ('direct', 'huddle', 'conference', 'group')`),
    check("comm_call_rooms_client_check", sql`(${t.kind} not in ('conference', 'group') or ${t.subAccountId} is not null) and (${t.kind} = 'conference') = (${t.callId} is not null)`),
  ],
);

/** A person in a room: rung (`id` is what rings, new for each ring), on it, or no longer. */
export const commCallRoomMembers = pgTable(
  "comm_call_room_members",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    roomId: uuid("room_id")
      .notNull()
      .references(() => commCallRooms.id, { onDelete: "cascade" }),
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    subAccountId: uuid("sub_account_id"),
    userId: uuid("user_id")
      .notNull()
      .references(() => profiles.id, { onDelete: "cascade" }),
    side: text("side").notNull(),
    state: text("state").notNull(),
    invitedBy: uuid("invited_by").references(() => profiles.id, { onDelete: "set null" }),
    invitedAt: timestamp("invited_at", { withTimezone: true }),
    /** When the push for this ring went out (once). */
    alertedAt: timestamp("alerted_at", { withTimezone: true }),
    joinedAt: timestamp("joined_at", { withTimezone: true }),
    leftAt: timestamp("left_at", { withTimezone: true }),
    /** The page the person is on the call from (a random id): opening it elsewhere takes over. */
    session: uuid("session"),
    joinSeq: integer("join_seq").notNull().default(0),
    muted: boolean("muted").notNull().default(false),
    /** Their camera is on (My team's calls). */
    camera: boolean("camera").notNull().default(false),
    /** The page's last sign of life; people who went quiet are taken off. */
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "comm_call_room_members_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    uniqueIndex("comm_call_room_members_key").on(t.roomId, t.userId),
    index("comm_call_room_members_user_idx").on(t.userId, t.state),
    check("comm_call_room_members_side_check", sql`${t.side} in ('agency', 'client', 'account')`),
    check("comm_call_room_members_state_check", sql`${t.state} in ('ringing', 'joined', 'declined', 'missed', 'cancelled', 'left')`),
  ],
);

/**
 * WebRTC messages between two pages in a room (an offer, an answer, ICE candidates), read by the one they're for and
 * then removed. They hold network addresses: not audited, and nobody can select them.
 */
export const commCallRoomSignals = pgTable(
  "comm_call_room_signals",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    roomId: uuid("room_id")
      .notNull()
      .references(() => commCallRooms.id, { onDelete: "cascade" }),
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    subAccountId: uuid("sub_account_id"),
    fromUser: uuid("from_user").notNull(),
    toUser: uuid("to_user").notNull(),
    fromSession: uuid("from_session").notNull(),
    toSession: uuid("to_session").notNull(),
    payload: jsonb("payload").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "comm_call_room_signals_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    index("comm_call_room_signals_to_idx").on(t.roomId, t.toUser, t.id),
    check("comm_call_room_signals_size_check", sql`length(${t.payload}::text) <= 60000`),
  ],
);

/**
 * Whether an agency's client calls are recorded on their own (docs/COMM-HUB.md "Call recordings"). No row: yes. A table of
 * its own, so the deploy before it keeps reading `agencies` as before.
 */
export const commCallRecordingSettings = pgTable("comm_call_recording_settings", {
  agencyId: uuid("agency_id")
    .primaryKey()
    .references(() => agencies.id, { onDelete: "cascade" }),
  autoRecord: boolean("auto_record").notNull().default(true),
  updatedBy: uuid("updated_by").references(() => profiles.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * A recording of a client call (docs/COMM-HUB.md "Call recordings"), made by the page of one of the agency's people on it
 * and sent to the private "call-recordings" bucket a few seconds at a time. Only the agency's team on that client can
 * read it. Team calls and huddles have no client account and are never recorded.
 */
export const commCallRecordings = pgTable(
  "comm_call_recordings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    callId: uuid("call_id").references(() => commCalls.id, { onDelete: "set null" }),
    /** A call with the voice Account Manager instead (docs/VOICE-AGENT.md), recorded by the client's own page. */
    voiceCallId: uuid("voice_call_id").references(() => voiceAgentCalls.id, { onDelete: "set null" }),
    /** Whose page records, and which page (a random id). */
    recorderUserId: uuid("recorder_user_id").references(() => profiles.id, { onDelete: "set null" }),
    session: uuid("session").notNull(),
    /** Started on its own (the agency's setting), not with the Record button. */
    auto: boolean("auto").notNull().default(false),
    /** recording: parts are arriving. uploaded: they all have. ready: joined into one file (`path`). */
    status: text("status").notNull().default("recording"),
    /** Why it stopped: the call ended or the person left it, someone pressed Stop, or the page went quiet. */
    stopReason: text("stop_reason"),
    stoppedBy: uuid("stopped_by").references(() => profiles.id, { onDelete: "set null" }),
    mime: text("mime").notNull(),
    parts: integer("parts").notNull().default(0),
    bytes: bigint("bytes", { mode: "number" }).notNull().default(0),
    durationMs: integer("duration_ms").notNull().default(0),
    /** Who was on the call: [{ id, name, side }], as they were then. */
    participants: jsonb("participants").$type<{ id: string; name: string; side: "agency" | "client" }[]>().notNull().default([]),
    path: text("path"),
    transcriptStatus: text("transcript_status").notNull().default("waiting"),
    transcriptError: text("transcript_error"),
    /** The runner's tries, when the next one is due, and its hold on the row. */
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }),
    claim: uuid("claim"),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    lastPartAt: timestamp("last_part_at", { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "comm_call_recordings_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("comm_call_recordings_place_key").on(t.id, t.subAccountId, t.agencyId),
    // One page records a call at a time.
    uniqueIndex("comm_call_recordings_live_key").on(t.callId).where(sql`status = 'recording' and stop_reason is null`),
    index("comm_call_recordings_call_idx").on(t.callId),
    uniqueIndex("comm_call_recordings_voice_call_key").on(t.voiceCallId),
    index("comm_call_recordings_sub_account_idx").on(t.subAccountId, t.startedAt.desc()),
    index("comm_call_recordings_agency_idx").on(t.agencyId, t.startedAt.desc()),
    index("comm_call_recordings_open_idx").on(t.lastPartAt).where(sql`status = 'recording'`),
    index("comm_call_recordings_due_idx").on(t.nextAttemptAt).where(sql`transcript_status in ('pending', 'processing')`),
    check("comm_call_recordings_status_check", sql`${t.status} in ('recording', 'uploaded', 'ready')`),
    check("comm_call_recordings_stop_check", sql`${t.stopReason} is null or ${t.stopReason} in ('ended', 'manual', 'lost')`),
    check("comm_call_recordings_mime_check", sql`${t.mime} in ('audio/webm', 'audio/mp4', 'audio/ogg')`),
    check("comm_call_recordings_transcript_check", sql`${t.transcriptStatus} in ('waiting', 'pending', 'processing', 'ready', 'failed')`),
    check("comm_call_recordings_size_check", sql`${t.parts} >= 0 and ${t.bytes} >= 0 and ${t.durationMs} >= 0`),
  ],
);

/** What was said on a recorded call: the whole text, and its lines with times and speakers when the provider gives them. */
export const commCallTranscripts = pgTable(
  "comm_call_transcripts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    recordingId: uuid("recording_id").notNull(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    text: text("text").notNull(),
    /** [{ start, end, speaker, text }], times in seconds. */
    segments: jsonb("segments").$type<{ start: number; end: number; speaker: string | null; text: string }[]>().notNull().default([]),
    language: text("language"),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "comm_call_transcripts_recording_fk", columns: [t.recordingId, t.subAccountId, t.agencyId], foreignColumns: [commCallRecordings.id, commCallRecordings.subAccountId, commCallRecordings.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "comm_call_transcripts_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    uniqueIndex("comm_call_transcripts_recording_key").on(t.recordingId),
    check("comm_call_transcripts_segments_check", sql`jsonb_typeof(${t.segments}) = 'array'`),
  ],
);
