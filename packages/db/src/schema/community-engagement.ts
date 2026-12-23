import { sql } from "drizzle-orm";
import { type AnyPgColumn, bigint, boolean, check, date, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { communityChannels, communityEvents } from "./community";
import { communityTiers } from "./community-tiers";
import { contacts } from "./crm";
import { portals } from "./courses";
import { profiles, subAccounts } from "./tenancy";

/**
 * Community Phases 4 and 5 (docs/COMMUNITY.md "Points", "Levels and badges", "Streaks", "Teams", "Leaderboard",
 * "Event RSVPs and live rooms", "Challenges", "Engagement analytics"): the points ledger and its rules, levels, badges,
 * streaks, check-ins, teams, leaderboard settings, event RSVPs, attendance and live chat, challenges and the upgrade
 * funnel. Policies, triggers and functions are in the custom migrations next to this one.
 */

const tenantColumns = {
  agencyId: uuid("agency_id").notNull(),
  subAccountId: uuid("sub_account_id").notNull(),
};
const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};
const subFk = (name: string, t: { subAccountId: AnyPgColumn; agencyId: AnyPgColumn }) =>
  foreignKey({ name, columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade");
const portalFk = (name: string, t: { portalId: AnyPgColumn; subAccountId: AnyPgColumn }) =>
  foreignKey({ name, columns: [t.portalId, t.subAccountId], foreignColumns: [portals.id, portals.subAccountId] }).onDelete("cascade");
const contactFk = (name: string, t: { contactId: AnyPgColumn; subAccountId: AnyPgColumn }) =>
  foreignKey({ name, columns: [t.contactId, t.subAccountId], foreignColumns: [contacts.id, contacts.subAccountId] }).onDelete("cascade");

/** A portal's points for one kind of activity; a portal without a row uses the default (app.points_rule). */
export const communityPointsRules = pgTable(
  "community_points_rules",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    portalId: uuid("portal_id").notNull(),
    ruleKey: text("rule_key").notNull(),
    label: text("label").notNull(),
    points: integer("points").notNull(),
    /** The most a member can earn from this rule in one day (the account's clock); null: no cap. */
    dailyCap: integer("daily_cap"),
    enabled: boolean("enabled").notNull().default(true),
    ...timestamps,
  },
  (t) => [
    subFk("community_points_rules_sub_account_fk", t),
    portalFk("community_points_rules_portal_fk", t),
    unique("community_points_rules_key").on(t.portalId, t.ruleKey),
    check(
      "community_points_rules_rule_check",
      sql`${t.ruleKey} in ('post', 'comment', 'like_received', 'lesson_completed', 'daily_check_in', 'event_rsvp', 'event_attended', 'challenge_task_done', 'challenge_completed', 'intro_post', 'module_completed', 'course_completed', 'replay_watched')`,
    ),
    check("community_points_rules_label_check", sql`char_length(btrim(${t.label})) between 1 and 60`),
    check("community_points_rules_points_check", sql`${t.points} between 0 and 1000`),
    check("community_points_rules_cap_check", sql`${t.dailyCap} is null or ${t.dailyCap} between 1 and 100000`),
  ],
);

/**
 * Every point a member earned or lost in one portal. Awards and reversals are rows (a reversal is negative), written by
 * triggers and the portal's functions; the team adds manual adjustments ('manual'). Starts empty per portal: points from
 * before the ledger aren't copied in (community_points_grandfather keeps them for level unlocks only).
 */
export const communityPointsLedger = pgTable(
  "community_points_ledger",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    ...tenantColumns,
    portalId: uuid("portal_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    /** A rule key, or 'manual'. */
    ruleKey: text("rule_key").notNull(),
    points: integer("points").notNull(),
    /** What earned it: 'post', 'comment', 'post_like', 'comment_like', 'lesson', 'checkin', 'event', 'challenge_task', 'challenge', 'manual'. */
    sourceType: text("source_type").notNull(),
    sourceId: uuid("source_id"),
    /** Who caused it when that isn't the member (the person who liked); for an event, its date. */
    sourceKey: text("source_key"),
    /** The account's day it counts for (caps, Week / Month). */
    day: date("day").notNull(),
    note: text("note"),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    subFk("community_points_ledger_sub_account_fk", t),
    portalFk("community_points_ledger_portal_fk", t),
    contactFk("community_points_ledger_contact_fk", t),
    check("community_points_ledger_points_check", sql`${t.points} between -100000 and 100000 and ${t.points} <> 0`),
    check("community_points_ledger_note_check", sql`${t.note} is null or char_length(${t.note}) <= 200`),
    check("community_points_ledger_source_key_check", sql`${t.sourceKey} is null or char_length(${t.sourceKey}) <= 100`),
    index("community_points_ledger_member_idx").on(t.portalId, t.contactId, t.createdAt),
    index("community_points_ledger_day_idx").on(t.portalId, t.day),
    index("community_points_ledger_source_idx").on(t.sourceType, t.sourceId),
    index("community_points_ledger_contact_idx").on(t.contactId),
  ],
);

/** A member's points per day in one portal (kept by a trigger on the ledger), for Week / Month boards. */
export const communityPointsDaily = pgTable(
  "community_points_daily",
  {
    ...tenantColumns,
    portalId: uuid("portal_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    day: date("day").notNull(),
    points: integer("points").notNull().default(0),
  },
  (t) => [
    primaryKey({ name: "community_points_daily_pkey", columns: [t.portalId, t.contactId, t.day] }),
    subFk("community_points_daily_sub_account_fk", t),
    portalFk("community_points_daily_portal_fk", t),
    contactFk("community_points_daily_contact_fk", t),
    index("community_points_daily_day_idx").on(t.portalId, t.day),
  ],
);

/** A member's all-time points in one portal (kept by a trigger on the ledger), so boards of 10k+ members stay quick. */
export const communityPointsTotals = pgTable(
  "community_points_totals",
  {
    ...tenantColumns,
    portalId: uuid("portal_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    points: integer("points").notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "community_points_totals_pkey", columns: [t.portalId, t.contactId] }),
    subFk("community_points_totals_sub_account_fk", t),
    portalFk("community_points_totals_portal_fk", t),
    contactFk("community_points_totals_contact_fk", t),
    index("community_points_totals_rank_idx").on(t.portalId, t.points),
  ],
);

/**
 * The points and level a member had before the ledger started (the old live count), kept only so courses unlocked by
 * level stay unlocked. Never shown and never ranked.
 */
export const communityPointsGrandfather = pgTable(
  "community_points_grandfather",
  {
    ...tenantColumns,
    portalId: uuid("portal_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    points: integer("points").notNull(),
    level: integer("level").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "community_points_grandfather_pkey", columns: [t.portalId, t.contactId] }),
    subFk("community_points_grandfather_sub_account_fk", t),
    portalFk("community_points_grandfather_portal_fk", t),
    contactFk("community_points_grandfather_contact_fk", t),
  ],
);

/** A portal's own levels (names, icons and the points they start at); none: the default nine. */
export const communityLevels = pgTable(
  "community_levels",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    portalId: uuid("portal_id").notNull(),
    level: integer("level").notNull(),
    name: text("name").notNull(),
    /** A Lucide icon name or one emoji. */
    icon: text("icon"),
    minPoints: integer("min_points").notNull(),
    /**
     * How the level is reached: 'points' (min_points, as before), 'steps' (every row of community_level_requirements) or
     * 'both'. Levels other than plain points, or with a required tier, are "gated" and only ever raise a member's level.
     */
    unlockMode: text("unlock_mode").notNull().default("points"),
    /** A paid-programme level: only members holding this tier (or a higher one) reach it. Same portal (a trigger). */
    requiredTierId: uuid("required_tier_id").references(() => communityTiers.id, { onDelete: "set null" }),
    /** A ready-made badge's key (LEVEL_BADGES in core); none: picked by the level's place among the levels. */
    badge: text("badge"),
    /** The team's own badge image, shown instead of the ready-made one. */
    badgeImageUrl: text("badge_image_url"),
    /** One or two sentences members read on the level's card. */
    description: text("description"),
    /** What reaching the level gives ("A free 1:1 call"). */
    reward: text("reward"),
    ...timestamps,
  },
  (t) => [
    // Foreign keys no other index starts with (migration 1506).
    index("community_levels_sub_account_idx").on(t.subAccountId),
    subFk("community_levels_sub_account_fk", t),
    portalFk("community_levels_portal_fk", t),
    unique("community_levels_key").on(t.portalId, t.level),
    unique("community_levels_id_portal_key").on(t.id, t.portalId),
    check("community_levels_unlock_mode_check", sql`${t.unlockMode} in ('points', 'steps', 'both')`),
    check("community_levels_first_check", sql`${t.level} > 1 or (${t.unlockMode} = 'points' and ${t.requiredTierId} is null)`),
    check("community_levels_level_check", sql`${t.level} between 1 and 20`),
    check("community_levels_name_check", sql`char_length(btrim(${t.name})) between 1 and 40`),
    check("community_levels_icon_check", sql`${t.icon} is null or char_length(${t.icon}) between 1 and 40`),
    check("community_levels_points_check", sql`${t.minPoints} between 0 and 100000000 and (${t.level} > 1 or ${t.minPoints} = 0)`),
    check("community_levels_badge_check", sql`${t.badge} is null or ${t.badge} ~ '^[a-z0-9_]{1,30}$'`),
    check("community_levels_badge_image_check", sql`${t.badgeImageUrl} is null or (${t.badgeImageUrl} ~ '^https://[^[:space:]"<>]+$' and length(${t.badgeImageUrl}) <= 1000)`),
    check("community_levels_description_check", sql`${t.description} is null or char_length(${t.description}) <= 200`),
    check("community_levels_reward_check", sql`${t.reward} is null or char_length(${t.reward}) <= 120`),
  ],
);

/** A badge members earn in one portal: automatically when they meet its criteria, or given by the team ('manual'). */
export const communityBadges = pgTable(
  "community_badges",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    portalId: uuid("portal_id").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    icon: text("icon"),
    color: text("color"),
    imageUrl: text("image_url"),
    /** 'points', 'level', 'streak', 'posts', 'comments', 'lessons', 'challenges', 'events' or 'manual'. */
    criteria: text("criteria").notNull(),
    threshold: integer("threshold"),
    enabled: boolean("enabled").notNull().default(true),
    /** The built-in streak badges ('streak_7', 'streak_21', 'streak_45'), added once per portal. */
    builtinKey: text("builtin_key"),
    position: integer("position").notNull().default(0),
    ...timestamps,
  },
  (t) => [
    subFk("community_badges_sub_account_fk", t),
    portalFk("community_badges_portal_fk", t),
    unique("community_badges_id_sub_account_key").on(t.id, t.subAccountId),
    unique("community_badges_builtin_key").on(t.portalId, t.builtinKey),
    check("community_badges_name_check", sql`char_length(btrim(${t.name})) between 1 and 60`),
    check("community_badges_description_check", sql`${t.description} is null or char_length(${t.description}) <= 300`),
    check("community_badges_icon_check", sql`${t.icon} is null or char_length(${t.icon}) between 1 and 40`),
    check("community_badges_color_check", sql`${t.color} is null or ${t.color} ~ '^#[0-9a-f]{6}$'`),
    check("community_badges_image_check", sql`${t.imageUrl} is null or (${t.imageUrl} ~ '^https://[^[:space:]"<>]+$' and length(${t.imageUrl}) <= 1000)`),
    check(
      "community_badges_criteria_check",
      sql`${t.criteria} in ('points', 'level', 'streak', 'posts', 'comments', 'lessons', 'challenges', 'events', 'manual')`,
    ),
    check(
      "community_badges_threshold_check",
      sql`(${t.criteria} = 'manual' and ${t.threshold} is null) or (${t.criteria} <> 'manual' and ${t.threshold} between 1 and 100000000)`,
    ),
    check("community_badges_builtin_check", sql`${t.builtinKey} is null or ${t.builtinKey} in ('streak_7', 'streak_21', 'streak_45')`),
    index("community_badges_portal_idx").on(t.portalId, t.position),
  ],
);

/** A badge a member holds. `seen_at` is when the member was shown its celebration. */
export const communityMemberBadges = pgTable(
  "community_member_badges",
  {
    ...tenantColumns,
    badgeId: uuid("badge_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    portalId: uuid("portal_id").notNull(),
    awardedBy: uuid("awarded_by").references(() => profiles.id, { onDelete: "set null" }),
    automatic: boolean("automatic").notNull().default(true),
    seenAt: timestamp("seen_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Foreign keys no other index starts with (migration 1506).
    index("community_member_badges_contact_idx").on(t.contactId),
    index("community_member_badges_sub_account_idx").on(t.subAccountId),
    primaryKey({ name: "community_member_badges_pkey", columns: [t.badgeId, t.contactId] }),
    subFk("community_member_badges_sub_account_fk", t),
    foreignKey({ name: "community_member_badges_badge_fk", columns: [t.badgeId, t.subAccountId], foreignColumns: [communityBadges.id, communityBadges.subAccountId] }).onDelete("cascade"),
    contactFk("community_member_badges_contact_fk", t),
    portalFk("community_member_badges_portal_fk", t),
    index("community_member_badges_member_idx").on(t.portalId, t.contactId),
  ],
);

/** A member's daily streaks in one portal: 'activity' (any points that day) and 'checkin' (the daily check-in). */
export const communityMemberStreaks = pgTable(
  "community_member_streaks",
  {
    ...tenantColumns,
    portalId: uuid("portal_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    kind: text("kind").notNull(),
    current: integer("current").notNull().default(0),
    longest: integer("longest").notNull().default(0),
    lastDay: date("last_day"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "community_member_streaks_pkey", columns: [t.portalId, t.contactId, t.kind] }),
    subFk("community_member_streaks_sub_account_fk", t),
    portalFk("community_member_streaks_portal_fk", t),
    contactFk("community_member_streaks_contact_fk", t),
    check("community_member_streaks_kind_check", sql`${t.kind} in ('activity', 'checkin')`),
  ],
);

/** One daily check-in per member per day (the account's clock). */
export const communityCheckins = pgTable(
  "community_checkins",
  {
    ...tenantColumns,
    portalId: uuid("portal_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    day: date("day").notNull(),
    /** What checked the member in: the 'button', a post in a check-in channel ('channel_post') or a mini app ('app_event'). */
    source: text("source").notNull().default("button"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "community_checkins_pkey", columns: [t.portalId, t.contactId, t.day] }),
    check("community_checkins_source_check", sql`${t.source} in ('button', 'channel_post', 'app_event')`),
    subFk("community_checkins_sub_account_fk", t),
    portalFk("community_checkins_portal_fk", t),
    contactFk("community_checkins_contact_fk", t),
    index("community_checkins_day_idx").on(t.portalId, t.day),
  ],
);

/** Teams of members in one portal, for team mini-boards. */
export const communityTeams = pgTable(
  "community_teams",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    portalId: uuid("portal_id").notNull(),
    name: text("name").notNull(),
    color: text("color"),
    icon: text("icon"),
    ...timestamps,
  },
  (t) => [
    subFk("community_teams_sub_account_fk", t),
    portalFk("community_teams_portal_fk", t),
    unique("community_teams_id_sub_account_key").on(t.id, t.subAccountId),
    unique("community_teams_id_portal_key").on(t.id, t.portalId),
    check("community_teams_name_check", sql`char_length(btrim(${t.name})) between 1 and 60`),
    check("community_teams_color_check", sql`${t.color} is null or ${t.color} ~ '^#[0-9a-f]{6}$'`),
    check("community_teams_icon_check", sql`${t.icon} is null or char_length(${t.icon}) between 1 and 40`),
    index("community_teams_portal_idx").on(t.portalId),
  ],
);

/** A member's team in a portal (one at most). */
export const communityTeamMembers = pgTable(
  "community_team_members",
  {
    ...tenantColumns,
    portalId: uuid("portal_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    teamId: uuid("team_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "community_team_members_pkey", columns: [t.portalId, t.contactId] }),
    subFk("community_team_members_sub_account_fk", t),
    foreignKey({ name: "community_team_members_team_fk", columns: [t.teamId, t.portalId], foreignColumns: [communityTeams.id, communityTeams.portalId] }).onDelete("cascade"),
    contactFk("community_team_members_contact_fk", t),
    index("community_team_members_team_idx").on(t.teamId),
  ],
);

/** A member's own leaderboard settings in one portal, and the last level they were congratulated on. */
export const communityLeaderboardPrefs = pgTable(
  "community_leaderboard_prefs",
  {
    ...tenantColumns,
    portalId: uuid("portal_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    /** Shown to other members as "Anonymous" on the boards. */
    hideName: boolean("hide_name").notNull().default(false),
    lastLevelSeen: integer("last_level_seen").notNull().default(1),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "community_leaderboard_prefs_pkey", columns: [t.portalId, t.contactId] }),
    subFk("community_leaderboard_prefs_sub_account_fk", t),
    portalFk("community_leaderboard_prefs_portal_fk", t),
    contactFk("community_leaderboard_prefs_contact_fk", t),
    check("community_leaderboard_prefs_level_check", sql`${t.lastLevelSeen} between 1 and 20`),
  ],
);

/** A portal's engagement settings: the feed widgets, replays and whether the built-in badges were added. */
export const communityEngagementSettings = pgTable(
  "community_engagement_settings",
  {
    ...tenantColumns,
    portalId: uuid("portal_id").primaryKey(),
    /** { hero: {...}, countdown: {...}, events: {...} } (packages/core/src/community-engagement-widgets). */
    widgets: jsonb("widgets").notNull().default(sql`'{}'::jsonb`),
    /** Where replays are posted when an event doesn't name a channel. */
    replayChannelId: uuid("replay_channel_id").references(() => communityChannels.id, { onDelete: "set null" }),
    recordingsPage: boolean("recordings_page").notNull().default(false),
    checkinsEnabled: boolean("checkins_enabled").notNull().default(true),
    badgesSeeded: boolean("badges_seeded").notNull().default(false),
    /** Effort-only privacy mode: members share effort (wins, check-ins), not personal results. Off by default. */
    effortOnlyMode: boolean("effort_only_mode").notNull().default(false),
    /** The channel wins are posted to in effort-only mode; a channel of this portal's own communities. */
    winsChannelId: uuid("wins_channel_id").references(() => communityChannels.id, { onDelete: "set null" }),
    /** The notice shown to members while effort-only mode is on; null shows the default wording. */
    effortOnlyNotice: text("effort_only_notice"),
    ...timestamps,
  },
  (t) => [
    subFk("community_engagement_settings_sub_account_fk", t),
    portalFk("community_engagement_settings_portal_fk", t),
    check("community_engagement_settings_widgets_check", sql`jsonb_typeof(${t.widgets}) = 'object' and length(${t.widgets}::text) <= 20000`),
    check("community_engagement_settings_effort_notice_check", sql`${t.effortOnlyNotice} is null or length(${t.effortOnlyNotice}) <= 2000`),
  ],
);

/** A member's RSVP to one date of an event. */
export const communityEventRsvps = pgTable(
  "community_event_rsvps",
  {
    ...tenantColumns,
    eventId: uuid("event_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    occursAt: timestamp("occurs_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "community_event_rsvps_pkey", columns: [t.eventId, t.contactId, t.occursAt] }),
    subFk("community_event_rsvps_sub_account_fk", t),
    foreignKey({ name: "community_event_rsvps_event_fk", columns: [t.eventId, t.subAccountId], foreignColumns: [communityEvents.id, communityEvents.subAccountId] }).onDelete("cascade"),
    contactFk("community_event_rsvps_contact_fk", t),
    index("community_event_rsvps_occurs_idx").on(t.eventId, t.occursAt),
  ],
);

/** Members who opened an event's live room for one date, and for how long. */
export const communityEventAttendance = pgTable(
  "community_event_attendance",
  {
    ...tenantColumns,
    eventId: uuid("event_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    occursAt: timestamp("occurs_at", { withTimezone: true }).notNull(),
    firstSeen: timestamp("first_seen", { withTimezone: true }).notNull().defaultNow(),
    lastSeen: timestamp("last_seen", { withTimezone: true }).notNull().defaultNow(),
    seconds: integer("seconds").notNull().default(0),
    /** 'youtube_live' (the room's heartbeat), 'join_click' (a Zoom / Meet Join link) or 'manual' (marked by the team). */
    source: text("source").notNull().default("youtube_live"),
    markedBy: uuid("marked_by").references(() => profiles.id, { onDelete: "set null" }),
    note: text("note"),
  },
  (t) => [
    primaryKey({ name: "community_event_attendance_pkey", columns: [t.eventId, t.contactId, t.occursAt] }),
    check("community_event_attendance_source_check", sql`${t.source} in ('youtube_live', 'join_click', 'manual')`),
    check("community_event_attendance_note_check", sql`${t.note} is null or char_length(${t.note}) <= 200`),
    subFk("community_event_attendance_sub_account_fk", t),
    foreignKey({ name: "community_event_attendance_event_fk", columns: [t.eventId, t.subAccountId], foreignColumns: [communityEvents.id, communityEvents.subAccountId] }).onDelete("cascade"),
    contactFk("community_event_attendance_contact_fk", t),
    check("community_event_attendance_seconds_check", sql`${t.seconds} between 0 and 86400`),
    index("community_event_attendance_occurs_idx").on(t.eventId, t.occursAt),
  ],
);

/** Chat and questions in an event's live room, for one date. */
export const communityEventMessages = pgTable(
  "community_event_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    eventId: uuid("event_id").notNull(),
    occursAt: timestamp("occurs_at", { withTimezone: true }).notNull(),
    /** The member who wrote it; null: the team. */
    contactId: uuid("contact_id"),
    authorUserId: uuid("author_user_id").references(() => profiles.id, { onDelete: "set null" }),
    kind: text("kind").notNull().default("chat"),
    body: text("body").notNull(),
    answered: boolean("answered").notNull().default(false),
    hidden: boolean("hidden").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    subFk("community_event_messages_sub_account_fk", t),
    foreignKey({ name: "community_event_messages_event_fk", columns: [t.eventId, t.subAccountId], foreignColumns: [communityEvents.id, communityEvents.subAccountId] }).onDelete("cascade"),
    contactFk("community_event_messages_contact_fk", t),
    check("community_event_messages_kind_check", sql`${t.kind} in ('chat', 'question')`),
    check("community_event_messages_body_check", sql`char_length(btrim(${t.body})) between 1 and 500`),
    index("community_event_messages_room_idx").on(t.eventId, t.occursAt, t.createdAt),
  ],
);

/** A challenge in one portal: a set of tasks over some days that members join and tick off. */
export const communityChallenges = pgTable(
  "community_challenges",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    portalId: uuid("portal_id").notNull(),
    title: text("title").notNull(),
    description: text("description"),
    coverUrl: text("cover_url"),
    /** 'draft', 'published' or 'archived'. */
    status: text("status").notNull().default("draft"),
    startsOn: date("starts_on").notNull(),
    days: integer("days").notNull(),
    /** Members may add a short note when they tick a task (off by default: progress only). */
    allowNotes: boolean("allow_notes").notNull().default(false),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    subFk("community_challenges_sub_account_fk", t),
    portalFk("community_challenges_portal_fk", t),
    unique("community_challenges_id_sub_account_key").on(t.id, t.subAccountId),
    check("community_challenges_title_check", sql`char_length(btrim(${t.title})) between 1 and 120`),
    check("community_challenges_description_check", sql`${t.description} is null or char_length(${t.description}) <= 5000`),
    check("community_challenges_cover_check", sql`${t.coverUrl} is null or (${t.coverUrl} ~ '^https://[^[:space:]"<>]+$' and length(${t.coverUrl}) <= 1000)`),
    check("community_challenges_status_check", sql`${t.status} in ('draft', 'published', 'archived')`),
    check("community_challenges_days_check", sql`${t.days} between 1 and 365`),
    index("community_challenges_portal_idx").on(t.portalId, t.startsOn),
  ],
);

/** A challenge's tasks, each on one day of the challenge (day 1 is its first). */
export const communityChallengeTasks = pgTable(
  "community_challenge_tasks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    challengeId: uuid("challenge_id").notNull(),
    day: integer("day").notNull(),
    title: text("title").notNull(),
    description: text("description"),
    position: integer("position").notNull().default(0),
    ...timestamps,
  },
  (t) => [
    subFk("community_challenge_tasks_sub_account_fk", t),
    foreignKey({ name: "community_challenge_tasks_challenge_fk", columns: [t.challengeId, t.subAccountId], foreignColumns: [communityChallenges.id, communityChallenges.subAccountId] }).onDelete("cascade"),
    unique("community_challenge_tasks_id_challenge_key").on(t.id, t.challengeId),
    check("community_challenge_tasks_day_check", sql`${t.day} between 1 and 365`),
    check("community_challenge_tasks_title_check", sql`char_length(btrim(${t.title})) between 1 and 200`),
    check("community_challenge_tasks_description_check", sql`${t.description} is null or char_length(${t.description}) <= 2000`),
    index("community_challenge_tasks_challenge_idx").on(t.challengeId, t.day, t.position),
  ],
);

/** Members who joined a challenge; `completed_at` once every task is ticked. */
export const communityChallengeMembers = pgTable(
  "community_challenge_members",
  {
    ...tenantColumns,
    challengeId: uuid("challenge_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "community_challenge_members_pkey", columns: [t.challengeId, t.contactId] }),
    subFk("community_challenge_members_sub_account_fk", t),
    foreignKey({ name: "community_challenge_members_challenge_fk", columns: [t.challengeId, t.subAccountId], foreignColumns: [communityChallenges.id, communityChallenges.subAccountId] }).onDelete("cascade"),
    contactFk("community_challenge_members_contact_fk", t),
    index("community_challenge_members_contact_idx").on(t.contactId),
  ],
);

/** A task a member ticked in a challenge. */
export const communityChallengeCheckins = pgTable(
  "community_challenge_checkins",
  {
    ...tenantColumns,
    challengeId: uuid("challenge_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    taskId: uuid("task_id").notNull(),
    /** The account's day it was ticked. */
    day: date("day").notNull(),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "community_challenge_checkins_pkey", columns: [t.challengeId, t.contactId, t.taskId] }),
    subFk("community_challenge_checkins_sub_account_fk", t),
    foreignKey({ name: "community_challenge_checkins_member_fk", columns: [t.challengeId, t.contactId], foreignColumns: [communityChallengeMembers.challengeId, communityChallengeMembers.contactId] }).onDelete("cascade"),
    foreignKey({ name: "community_challenge_checkins_task_fk", columns: [t.taskId, t.challengeId], foreignColumns: [communityChallengeTasks.id, communityChallengeTasks.challengeId] }).onDelete("cascade"),
    check("community_challenge_checkins_note_check", sql`${t.note} is null or char_length(${t.note}) <= 280`),
  ],
);

/** Steps toward an upgrade in a portal (seen a locked item, opened an Upgrade page, started a checkout, bought), recorded on the server. */
export const communityFunnelEvents = pgTable(
  "community_funnel_events",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    ...tenantColumns,
    portalId: uuid("portal_id").notNull(),
    contactId: uuid("contact_id"),
    step: text("step").notNull(),
    tierId: uuid("tier_id"),
    /** What it was about (an upgrade page slug, a group or course id). */
    ref: text("ref"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    subFk("community_funnel_events_sub_account_fk", t),
    portalFk("community_funnel_events_portal_fk", t),
    contactFk("community_funnel_events_contact_fk", t),
    check("community_funnel_events_step_check", sql`${t.step} in ('locked_view', 'upgrade_view', 'checkout_start', 'purchase')`),
    check("community_funnel_events_ref_check", sql`${t.ref} is null or char_length(${t.ref}) <= 200`),
    index("community_funnel_events_portal_idx").on(t.portalId, t.createdAt),
  ],
);
