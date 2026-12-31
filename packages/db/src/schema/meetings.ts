import { sql } from "drizzle-orm";
import { bigint, boolean, check, foreignKey, index, integer, jsonb, pgTable, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { appointments } from "./calendars";
import { commMeetings } from "./comm-hub";
import { contacts } from "./crm";
import { agencies, profiles, subAccounts } from "./tenancy";

/**
 * The meeting notetaker (docs/NOTETAKER.md): a bot on its own server joins a Google Meet, records its sound, and the app
 * transcribes and sums it up. Reads go through row-level security; every write goes through the app.meeting_* functions
 * (migration 1537).
 */

/** One Google Meet to record, being recorded, or recorded. */
export const meetingRecordings = pgTable(
  "meeting_recordings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    /**
     * Who can open it. contact: a meeting with one of the account's contacts (people with Contacts who can see that
     * contact). client: the agency's meeting with this client, internal: the agency's own about this client (both the
     * agency's team on the client only).
     */
    kind: text("kind").notNull(),
    title: text("title").notNull(),
    contactId: uuid("contact_id"),
    /** The booking it follows (an "Auto-record meetings" calendar); null when someone pasted the link. */
    appointmentId: uuid("appointment_id").references(() => appointments.id, { onDelete: "set null" }),
    /** The Client Hub meeting it follows, when the notetaker was left on for it. */
    commMeetingId: uuid("comm_meeting_id").references(() => commMeetings.id, { onDelete: "set null" }),
    /** It counts under the agency's own account, not the client's: that one's switch decides (app.meeting_allowed). */
    countsForAgency: boolean("counts_for_agency").notNull().default(false),
    meetUrl: text("meet_url").notNull(),
    startsAt: timestamp("starts_at", { withTimezone: true }).notNull(),
    endsAt: timestamp("ends_at", { withTimezone: true }).notNull(),
    status: text("status").notNull().default("scheduled"),
    /** Why it was canceled: the booking was, someone did, auto-record was turned off, or the notetaker was (access_off). */
    cancelReason: text("cancel_reason"),
    /** Someone asked the bot to leave. */
    stopRequested: boolean("stop_requested").notNull().default(false),
    /** Why it failed, as a code (MEETING_ERRORS in @asr/core meetings-client). */
    error: text("error"),
    /** After a failed try: what the meeting's page said, and a picture of it in R2's private bucket ("<sub_account_id>/meetings/<id>/join.jpg"). */
    joinDetail: text("join_detail"),
    joinShot: text("join_shot"),
    /** The notetaker's Google account as a guest of the calendar event, so Google lets it in: which address, on which event. */
    guestEmail: text("guest_email"),
    guestEventId: text("guest_event_id"),
    guestTries: integer("guest_tries").notNull().default(0),
    guestDueAt: timestamp("guest_due_at", { withTimezone: true }),
    /** The bot's hold on it: which server, its claim, when it last checked in, and its tries. */
    worker: text("worker"),
    claim: uuid("claim"),
    heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }),
    attempts: integer("attempts").notNull().default(0),
    startedAt: timestamp("started_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    /** The sound, in R2's private bucket: "<sub_account_id>/meetings/<id>/audio.webm". */
    path: text("path"),
    mime: text("mime"),
    bytes: bigint("bytes", { mode: "number" }).notNull().default(0),
    durationMs: integer("duration_ms").notNull().default(0),
    /** The names the bot saw in the meeting. */
    participants: jsonb("participants").$type<string[]>().notNull().default([]),
    /** Who spoke when, in seconds from the start of the recording: [{ s, e, n }]. */
    speakerTurns: jsonb("speaker_turns").$type<{ s: number; e: number; n: string }[]>().notNull().default([]),
    transcriptStatus: text("transcript_status").notNull().default("waiting"),
    transcriptError: text("transcript_error"),
    summaryStatus: text("summary_status").notNull().default("waiting"),
    summaryError: text("summary_error"),
    /** The transcriber's hold on it, its tries, and when the next one is due. */
    runClaim: uuid("run_claim"),
    runClaimedAt: timestamp("run_claimed_at", { withTimezone: true }),
    runAttempts: integer("run_attempts").notNull().default(0),
    nextRunAt: timestamp("next_run_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "meeting_recordings_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "meeting_recordings_contact_fk", columns: [t.contactId, t.subAccountId], foreignColumns: [contacts.id, contacts.subAccountId] }).onDelete("cascade"),
    unique("meeting_recordings_place_key").on(t.id, t.subAccountId, t.agencyId),
    // One live recording per booking.
    uniqueIndex("meeting_recordings_appointment_live_key").on(t.appointmentId).where(sql`appointment_id is not null and status in ('scheduled', 'joining', 'recording')`),
    index("meeting_recordings_appointment_idx").on(t.appointmentId),
    uniqueIndex("meeting_recordings_comm_meeting_live_key").on(t.commMeetingId).where(sql`comm_meeting_id is not null and status in ('scheduled', 'joining', 'recording')`),
    index("meeting_recordings_contact_idx").on(t.contactId, t.startsAt.desc()),
    index("meeting_recordings_sub_account_idx").on(t.subAccountId, t.startsAt.desc()),
    index("meeting_recordings_live_idx").on(t.startsAt).where(sql`status in ('scheduled', 'joining', 'recording')`),
    index("meeting_recordings_guest_idx").on(t.endsAt).where(sql`guest_event_id is not null`),
    index("meeting_recordings_run_idx").on(t.nextRunAt).where(sql`transcript_status in ('pending', 'processing') or summary_status in ('pending', 'processing')`),
    check("meeting_recordings_kind_check", sql`${t.kind} in ('contact', 'client', 'internal') and (${t.kind} = 'contact') = (${t.contactId} is not null)`),
    check("meeting_recordings_status_check", sql`${t.status} in ('scheduled', 'joining', 'recording', 'ready', 'failed', 'canceled')`),
    check("meeting_recordings_cancel_check", sql`${t.cancelReason} is null or ${t.cancelReason} in ('appointment', 'manual', 'calendar_off', 'access_off')`),
    check("meeting_recordings_url_check", sql`${t.meetUrl} ~ '^https://meet\\.google\\.com/[a-z]{3}-[a-z]{4}-[a-z]{3}$'`),
    check("meeting_recordings_title_check", sql`length(${t.title}) between 1 and 200`),
    check("meeting_recordings_times_check", sql`${t.endsAt} > ${t.startsAt}`),
    check("meeting_recordings_transcript_check", sql`${t.transcriptStatus} in ('waiting', 'pending', 'processing', 'ready', 'failed')`),
    check("meeting_recordings_summary_check", sql`${t.summaryStatus} in ('waiting', 'pending', 'processing', 'ready', 'failed')`),
    check("meeting_recordings_file_check", sql`(${t.status} <> 'ready' or ${t.path} is not null) and ${t.bytes} >= 0 and ${t.durationMs} >= 0`),
  ],
);

/** What was said, by whom, and the AI's summary of it. */
export const meetingTranscripts = pgTable(
  "meeting_transcripts",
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
    summary: text("summary"),
    /** [{ text, owner }]. */
    actionItems: jsonb("action_items").$type<{ text: string; owner: string | null }[]>().notNull().default([]),
    decisions: jsonb("decisions").$type<string[]>().notNull().default([]),
    summaryProvider: text("summary_provider"),
    summaryModel: text("summary_model"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "meeting_transcripts_recording_fk", columns: [t.recordingId, t.subAccountId, t.agencyId], foreignColumns: [meetingRecordings.id, meetingRecordings.subAccountId, meetingRecordings.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "meeting_transcripts_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    uniqueIndex("meeting_transcripts_recording_key").on(t.recordingId),
    check("meeting_transcripts_lists_check", sql`jsonb_typeof(${t.segments}) = 'array' and jsonb_typeof(${t.actionItems}) = 'array' and jsonb_typeof(${t.decisions}) = 'array'`),
  ],
);

/** What an agency's notetaker is called in its meetings. No row: "<Agency> Notetaker". */
export const meetingBotSettings = pgTable(
  "meeting_bot_settings",
  {
    agencyId: uuid("agency_id")
      .primaryKey()
      .references(() => agencies.id, { onDelete: "cascade" }),
    botName: text("bot_name").notNull(),
    updatedBy: uuid("updated_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [check("meeting_bot_settings_name_check", sql`length(btrim(${t.botName})) between 2 and 60`)],
);

/** The bot servers that checked in, for the "is it set up" status. Platform records: no one reads the table directly. */
export const meetingBotWorkers = pgTable("meeting_bot_workers", {
  name: text("name").primaryKey(),
  version: text("version"),
  capacity: integer("capacity").notNull().default(0),
  active: integer("active").notNull().default(0),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Agencies the super admin turned the notetaker on for. No row: off, so every new agency starts without it. */
export const meetingAgencyAccess = pgTable("meeting_agency_access", {
  agencyId: uuid("agency_id")
    .primaryKey()
    .references(() => agencies.id, { onDelete: "cascade" }),
  enabled: boolean("enabled").notNull().default(false),
  updatedBy: uuid("updated_by").references(() => profiles.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Client accounts their agency turned the notetaker on for; it counts only while the agency has it. No row: off. */
export const meetingAccountAccess = pgTable(
  "meeting_account_access",
  {
    subAccountId: uuid("sub_account_id").primaryKey(),
    agencyId: uuid("agency_id").notNull(),
    enabled: boolean("enabled").notNull().default(false),
    updatedBy: uuid("updated_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "meeting_account_access_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    index("meeting_account_access_agency_idx").on(t.agencyId),
  ],
);
