import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, index, integer, jsonb, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { profiles, subAccounts } from "./tenancy";

const tenantColumns = {
  agencyId: uuid("agency_id").notNull(),
  subAccountId: uuid("sub_account_id").notNull(),
};

/**
 * A webinar. "live": one session at a set time, streamed on the client's own YouTube live link (pasted) or Zoom.
 * "evergreen": a recorded video replayed at set times every day, in sync for everyone in a session.
 */
export const webinars = pgTable(
  "webinars",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    title: text("title").notNull(),
    description: text("description"),
    kind: text("kind").notNull().default("evergreen"),
    status: text("status").notNull().default("draft"),
    videoUrl: text("video_url"),
    /** Live webinars held on an outside platform (Zoom, Google Meet…): the tracked join link logs attendance, then sends people here. */
    joinUrl: text("join_url"),
    durationMinutes: integer("duration_minutes").notNull().default(60),
    timezone: text("timezone").notNull().default("Asia/Kolkata"),
    /** live: the session time. */
    startsAt: timestamp("starts_at", { withTimezone: true }),
    /** evergreen: daily session times "HH:MM" in the webinar's time zone. */
    dailyTimes: text("daily_times").array().notNull().default(sql`'{}'::text[]`),
    /** Offer button: { label, url, atMinute } */
    offer: jsonb("offer").$type<{ label: string; url: string; atMinute: number } | null>(),
    replayHours: integer("replay_hours").notNull().default(24),
    /** The pitch / offer moment (seconds into the session) for watch-time reports and "reached the pitch"; null = the offer's minute. */
    pitchAtSeconds: integer("pitch_at_seconds"),
    tags: text("tags").array().notNull().default(sql`'{}'::text[]`),
    /** Evergreen scheduling: weekdays, specific dates, blackout dates, just-in-time, instant watch, late join. */
    schedule: jsonb("schedule").$type<Record<string, unknown>>().notNull().default({}),
    /** Room settings: host name, simulated attendee count, chat mode, reactions. */
    room: jsonb("room").$type<Record<string, unknown>>().notNull().default({}),
    /** Timeline of timed moments: simulated chat lines, offers, polls, handouts, announcements. */
    interactions: jsonb("interactions").$type<Record<string, unknown>[]>().notNull().default([]),
    /** Optional registration password (sha256, hex). */
    passwordHash: text("password_hash"),
    /** Live webinars: what the host is showing right now (status, offer, poll, handouts, announcement) and a log for the replay. */
    liveState: jsonb("live_state").$type<Record<string, unknown>>().notNull().default({}),
    /** Reminder emails: on/off and custom subject/text per kind (confirmation, 24h, 1h, 15m, start, replay_attended, replay_missed). */
    reminders: jsonb("reminders").$type<Record<string, unknown>>().notNull().default({}),
    /** Left from the old "Connect YouTube" (removed): broadcast and stream ids, ingest address, encrypted stream key. Cleared by Disconnect. */
    youtube: jsonb("youtube").$type<Record<string, unknown> | null>(),
    /** Unguessable name of the realtime channel attendees listen on for "something changed". */
    liveTopic: text("live_topic").notNull().default(sql`replace(gen_random_uuid()::text, '-', '')`),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "webinars_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("webinars_id_sub_account_key").on(t.id, t.subAccountId),
    check("webinars_kind_check", sql`${t.kind} in ('live', 'evergreen')`),
    check("webinars_status_check", sql`${t.status} in ('draft', 'published')`),
    check("webinars_join_url_check", sql`${t.joinUrl} is null or (${t.kind} = 'live' and ${t.joinUrl} ~ '^https://')`),
    check("webinars_numbers_check", sql`${t.durationMinutes} between 5 and 600 and ${t.replayHours} between 0 and 720`),
    check("webinars_pitch_check", sql`${t.pitchAtSeconds} is null or ${t.pitchAtSeconds} between 0 and 36000`),
  ],
);

/** A registration for one session. Reminders and attendance are tracked here. */
export const webinarRegistrations = pgTable(
  "webinar_registrations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    webinarId: uuid("webinar_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    sessionAt: timestamp("session_at", { withTimezone: true }).notNull(),
    registeredAt: timestamp("registered_at", { withTimezone: true }).notNull().defaultNow(),
    /** Reminder emails already sent: "confirmation", "1h", "start". */
    remindersSent: text("reminders_sent").array().notNull().default(sql`'{}'::text[]`),
    attendedAt: timestamp("attended_at", { withTimezone: true }),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    offerClickedAt: timestamp("offer_clicked_at", { withTimezone: true }),
    origin: text("origin"),
    /** Seconds watched (counted in 30-second beats) and the furthest point reached, for drop-off charts. */
    watchSeconds: integer("watch_seconds").notNull().default(0),
    maxOffsetSeconds: integer("max_offset_seconds").notNull().default(0),
    viewerTimezone: text("viewer_timezone"),
    handoutClickedAt: timestamp("handout_clicked_at", { withTimezone: true }),
    replayAt: timestamp("replay_at", { withTimezone: true }),
    /** When their furthest point first passed the pitch moment. */
    reachedPitchAt: timestamp("reached_pitch_at", { withTimezone: true }),
    /** When they were found to have left before the pitch ("Left a webinar before the pitch" fired). */
    leftEarlyAt: timestamp("left_early_at", { withTimezone: true }),
    /** When the contact's watch fields were last updated from this registration (after they stop watching). */
    fieldsSyncedAt: timestamp("fields_synced_at", { withTimezone: true }),
    /** The visitor's tracking when this was made (native tracker, T5): the same keys as the contact's Tracking details. */
    tracking: jsonb("tracking").$type<Record<string, string>>().notNull().default({}),
  },
  (t) => [
    foreignKey({ name: "webinar_registrations_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "webinar_registrations_webinar_fk", columns: [t.webinarId, t.subAccountId], foreignColumns: [webinars.id, webinars.subAccountId] }).onDelete("cascade"),
    unique("webinar_registrations_session_key").on(t.webinarId, t.contactId, t.sessionAt),
    index("webinar_registrations_session_idx").on(t.sessionAt),
    // Per-account counts by date (dashboard and reports: webinar registrations).
    index("webinar_registrations_sub_account_registered_idx").on(t.subAccountId, t.registeredAt),
  ],
);

/**
 * One viewing of the webinar room (a page load in one browser). Rejoins add sessions; the
 * registration holds the totals. Written only by `app.webinar_watch` (heartbeats from the room).
 */
export const webinarWatchSessions = pgTable(
  "webinar_watch_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    webinarId: uuid("webinar_id").notNull(),
    registrationId: uuid("registration_id").notNull().references(() => webinarRegistrations.id, { onDelete: "cascade" }),
    contactId: uuid("contact_id").notNull(),
    /** Random id the room makes when it loads, so beats from the same page add up. */
    clientId: uuid("client_id").notNull(),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    /** Seconds the video actually played with the page visible. */
    watchedSeconds: integer("watched_seconds").notNull().default(0),
    /** The furthest point reached in the session's timeline (live: time since it started; replay: video position). */
    maxPositionSeconds: integer("max_position_seconds").notNull().default(0),
    /** Times they jumped ahead in a replay. */
    skips: integer("skips").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "webinar_watch_sessions_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "webinar_watch_sessions_webinar_fk", columns: [t.webinarId, t.subAccountId], foreignColumns: [webinars.id, webinars.subAccountId] }).onDelete("cascade"),
    unique("webinar_watch_sessions_client_key").on(t.registrationId, t.clientId),
    index("webinar_watch_sessions_webinar_idx").on(t.webinarId),
    check("webinar_watch_sessions_numbers_check", sql`${t.watchedSeconds} >= 0 and ${t.maxPositionSeconds} >= 0 and ${t.skips} >= 0`),
  ],
);

/** An attendee's answer to a poll in the room (one per poll). */
export const webinarPollVotes = pgTable(
  "webinar_poll_votes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    webinarId: uuid("webinar_id").notNull(),
    registrationId: uuid("registration_id").notNull().references(() => webinarRegistrations.id, { onDelete: "cascade" }),
    pollId: text("poll_id").notNull(),
    choice: integer("choice").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "webinar_poll_votes_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "webinar_poll_votes_webinar_fk", columns: [t.webinarId, t.subAccountId], foreignColumns: [webinars.id, webinars.subAccountId] }).onDelete("cascade"),
    unique("webinar_poll_votes_once").on(t.registrationId, t.pollId),
    index("webinar_poll_votes_poll_idx").on(t.webinarId, t.pollId),
  ],
);

/** A question an attendee asks in the room; the team answers from the dashboard. */
export const webinarQuestions = pgTable(
  "webinar_questions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    webinarId: uuid("webinar_id").notNull(),
    registrationId: uuid("registration_id").notNull().references(() => webinarRegistrations.id, { onDelete: "cascade" }),
    sessionAt: timestamp("session_at", { withTimezone: true }).notNull(),
    atSecond: integer("at_second").notNull().default(0),
    body: text("body").notNull(),
    answer: text("answer"),
    answeredAt: timestamp("answered_at", { withTimezone: true }),
    answeredBy: uuid("answered_by").references(() => profiles.id, { onDelete: "set null" }),
    hidden: boolean("hidden").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "webinar_questions_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "webinar_questions_webinar_fk", columns: [t.webinarId, t.subAccountId], foreignColumns: [webinars.id, webinars.subAccountId] }).onDelete("cascade"),
    index("webinar_questions_webinar_idx").on(t.webinarId, t.createdAt),
  ],
);

/** Live webinar chat: attendees' messages and questions, the host's messages and answers. */
export const webinarLiveMessages = pgTable(
  "webinar_live_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    webinarId: uuid("webinar_id").notNull(),
    sessionAt: timestamp("session_at", { withTimezone: true }).notNull(),
    /** The attendee who wrote it (null for the team). */
    registrationId: uuid("registration_id").references(() => webinarRegistrations.id, { onDelete: "cascade" }),
    /** The team member who wrote it (null for attendees). */
    authorUserId: uuid("author_user_id").references(() => profiles.id, { onDelete: "set null" }),
    authorName: text("author_name").notNull(),
    /** chat | question | answer */
    kind: text("kind").notNull().default("chat"),
    body: text("body").notNull(),
    /** An answer to this message (question). */
    replyTo: uuid("reply_to"),
    /** Answers only the asker sees. */
    private: boolean("private").notNull().default(false),
    pinned: boolean("pinned").notNull().default(false),
    highlighted: boolean("highlighted").notNull().default(false),
    hidden: boolean("hidden").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "webinar_live_messages_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "webinar_live_messages_webinar_fk", columns: [t.webinarId, t.subAccountId], foreignColumns: [webinars.id, webinars.subAccountId] }).onDelete("cascade"),
    check("webinar_live_messages_kind_check", sql`${t.kind} in ('chat', 'question', 'answer')`),
    index("webinar_live_messages_session_idx").on(t.webinarId, t.sessionAt, t.createdAt),
  ],
);

/**
 * A YouTube sign-in saved by the old "Connect YouTube" (removed: the app no longer asks Google for YouTube
 * access; live webinars take a pasted YouTube live link). Kept only so a saved one can be removed and revoked.
 * Tokens are encrypted with APP_ENCRYPTION_KEY.
 */
export const youtubeConnections = pgTable(
  "youtube_connections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    channelId: text("channel_id").notNull(),
    channelTitle: text("channel_title").notNull(),
    encryptedRefreshToken: text("encrypted_refresh_token").notNull(),
    encryptedAccessToken: text("encrypted_access_token"),
    accessExpiresAt: timestamp("access_expires_at", { withTimezone: true }),
    lastError: text("last_error"),
    connectedBy: uuid("connected_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "youtube_connections_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("youtube_connections_sub_account_key").on(t.subAccountId),
  ],
);
