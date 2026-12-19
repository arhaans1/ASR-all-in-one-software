import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { commAttachments, commConversations, commMessages } from "./comm-hub";
import { agencies, profiles, subAccounts } from "./tenancy";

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
