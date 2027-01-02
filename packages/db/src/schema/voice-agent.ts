import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid, type AnyPgColumn } from "drizzle-orm/pg-core";
import { commMeetings } from "./comm-hub";
import { agencies, profiles, subAccounts } from "./tenancy";

/**
 * A call with the voice Account Manager (docs/VOICE-AGENT.md): a client's (inbound), one it makes (outbound) or the
 * agency's own test (no client account). The browser talks to the voice provider itself; this row says whether the call
 * is allowed and still on, holds its words as they're said, and its summary afterwards. Written only by the
 * app.voice_call_* functions; the agency's team on that client reads it, the client never does.
 */
export const voiceAgentCalls = pgTable(
  "voice_agent_calls",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    /** Null: a test call. */
    subAccountId: uuid("sub_account_id"),
    /** The person on the call. */
    userId: uuid("user_id").references(() => profiles.id, { onDelete: "set null" }),
    direction: text("direction").notNull(),
    status: text("status").notNull().default("starting"),
    /** What an outbound call is about, and who asked for it. */
    purpose: text("purpose").notNull().default(""),
    requestedBy: uuid("requested_by").references(() => profiles.id, { onDelete: "set null" }),
    alertedAt: timestamp("alerted_at", { withTimezone: true }),
    provider: text("provider"),
    model: text("model"),
    /** Whose key pays: the account's own or the agency's. */
    keySource: text("key_source"),
    providerRef: text("provider_ref"),
    maxSeconds: integer("max_seconds").notNull().default(1200),
    answeredAt: timestamp("answered_at", { withTimezone: true }),
    lastBeatAt: timestamp("last_beat_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    endReason: text("end_reason"),
    durationS: integer("duration_s").notNull().default(0),
    /** Calls that run turn by turn on our server: what the agent was told at the start, until the call ends. */
    session: jsonb("session").$type<Record<string, unknown>>(),
    /** The words as they're said: { "00001": { who, text, at } }. */
    lines: jsonb("lines").$type<Record<string, { who: "agent" | "person"; text: string; at: number }>>().notNull().default({}),
    summaryStatus: text("summary_status").notNull().default("none"),
    summaryError: text("summary_error"),
    summary: text("summary").notNull().default(""),
    actionItems: jsonb("action_items").$type<{ text: string; owner: string | null }[]>().notNull().default([]),
    decisions: jsonb("decisions").$type<string[]>().notNull().default([]),
    /** What it wrote down for the team during the call. */
    notes: jsonb("notes").$type<string[]>().notNull().default([]),
    /** Made by a schedule (app.voice_schedules_due), and for which meeting. */
    scheduleId: uuid("schedule_id").references((): AnyPgColumn => voiceCallSchedules.id, { onDelete: "set null" }),
    meetingId: uuid("meeting_id").references(() => commMeetings.id, { onDelete: "set null" }),
    attempts: integer("attempts").notNull().default(0),
    nextRunAt: timestamp("next_run_at", { withTimezone: true }),
    claim: uuid("claim"),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "voice_agent_calls_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    index("voice_agent_calls_agency_idx").on(t.agencyId, t.createdAt.desc()),
    index("voice_agent_calls_sub_account_idx").on(t.subAccountId, t.createdAt.desc()),
    index("voice_agent_calls_user_idx").on(t.userId, t.createdAt.desc()),
    index("voice_agent_calls_live_idx").on(t.createdAt).where(sql`status in ('starting', 'ringing', 'active')`),
    index("voice_agent_calls_due_idx").on(t.nextRunAt).where(sql`summary_status in ('pending', 'processing')`),
    uniqueIndex("voice_agent_calls_meeting_key").on(t.scheduleId, t.meetingId).where(sql`meeting_id is not null`),
    index("voice_agent_calls_meeting_idx").on(t.meetingId),
    check("voice_agent_calls_direction_check", sql`${t.direction} in ('inbound', 'outbound', 'test') and (${t.direction} = 'test') = (${t.subAccountId} is null)`),
    check("voice_agent_calls_status_check", sql`${t.status} in ('starting', 'ringing', 'active', 'ended', 'missed', 'declined', 'failed')`),
    check("voice_agent_calls_summary_check", sql`${t.summaryStatus} in ('none', 'pending', 'processing', 'ready', 'failed')`),
    check("voice_agent_calls_lengths_check", sql`char_length(${t.purpose}) <= 2000 and jsonb_typeof(${t.lines}) = 'object' and ${t.durationS} >= 0`),
  ],
);

/** A kind of meeting the Account Manager can book during a call, and with whom ("Media buyer review"). The agency's. */
export const voiceMeetingTypes = pgTable(
  "voice_meeting_types",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id")
      .notNull()
      .references(() => agencies.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** When to offer it, in the agency's words. */
    whenToUse: text("when_to_use").notNull().default(""),
    minutes: integer("minutes").notNull().default(30),
    /** Any one of them takes it; empty: the client's Account Manager. */
    memberIds: uuid("member_ids").array().notNull().default(sql`'{}'::uuid[]`),
    days: text("days").array().notNull().default(sql`'{mon,tue,wed,thu,fri}'::text[]`),
    fromTime: text("from_time").notNull().default("10:00"),
    toTime: text("to_time").notNull().default("18:00"),
    timezone: text("timezone").notNull().default("Asia/Kolkata"),
    position: integer("position").notNull().default(0),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("voice_meeting_types_agency_idx").on(t.agencyId, t.position),
    check("voice_meeting_types_lengths_check", sql`char_length(${t.name}) between 1 and 80 and char_length(${t.whenToUse}) <= 500 and ${t.minutes} between 10 and 240 and cardinality(${t.memberIds}) <= 30`),
    check("voice_meeting_types_hours_check", sql`${t.days} <@ '{mon,tue,wed,thu,fri,sat,sun}'::text[] and cardinality(${t.days}) > 0 and ${t.fromTime} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' and ${t.toTime} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' and ${t.fromTime} < ${t.toTime}`),
  ],
);

/** When the Account Manager calls a client by itself: on set days, before their meetings, or once. */
export const voiceCallSchedules = pgTable(
  "voice_call_schedules",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    kind: text("kind").notNull(),
    /** The client's person to ring; null: whoever talks to the agency most. */
    userId: uuid("user_id").references(() => profiles.id, { onDelete: "set null" }),
    purpose: text("purpose").notNull(),
    days: text("days").array().notNull().default(sql`'{}'::text[]`),
    atTime: text("at_time"),
    timezone: text("timezone").notNull().default("Asia/Kolkata"),
    minutesBefore: integer("minutes_before"),
    enabled: boolean("enabled").notNull().default(true),
    nextRunAt: timestamp("next_run_at", { withTimezone: true }),
    lastRunAt: timestamp("last_run_at", { withTimezone: true }),
    /** Why the last one wasn't made; empty: it rang. */
    lastError: text("last_error").notNull().default(""),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "voice_call_schedules_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    index("voice_call_schedules_sub_account_idx").on(t.subAccountId),
    index("voice_call_schedules_due_idx").on(t.nextRunAt).where(sql`enabled and next_run_at is not null`),
    check("voice_call_schedules_kind_check", sql`case ${t.kind} when 'weekly' then cardinality(${t.days}) > 0 and ${t.days} <@ '{mon,tue,wed,thu,fri,sat,sun}'::text[] and ${t.atTime} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' when 'before_meeting' then ${t.minutesBefore} between 5 and 2880 when 'once' then true else false end`),
    check("voice_call_schedules_lengths_check", sql`char_length(${t.purpose}) between 1 and 1000 and char_length(${t.lastError}) <= 300`),
  ],
);
