import { sql } from "drizzle-orm";
import { type AnyPgColumn, boolean, check, date, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { communityChannels, communityEvents } from "./community";
import { communityBadges, communityLevels } from "./community-engagement";
import { communityTiers } from "./community-tiers";
import { courseLessons, portals } from "./courses";
import { contacts } from "./crm";
import { profiles, subAccounts } from "./tenancy";

/**
 * Community growth groundwork (1491/1492, docs/COMMUNITY.md "Hybrid levels", "Channel points", "Custom point actions",
 * "Replays watched", "Points rewards", "Member journey", "Mini apps"): the tables later phases build on. Policies,
 * triggers and functions are in 1492.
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

/** What a level step or an automatic journey step checks (app.level_requirement_met). */
export const COMMUNITY_STEP_KINDS = [
  "module_completed",
  "course_completed",
  "lesson_completed",
  "channel_post_count",
  "checkin_streak",
  "activity_streak",
  "events_attended",
  "challenge_completed",
  "custom_action",
  "app_event",
] as const;
const stepKinds = sql.raw(COMMUNITY_STEP_KINDS.map((k) => `'${k}'`).join(", "));
const jsonObject = (c: AnyPgColumn, max: number) => sql`jsonb_typeof(${c}) = 'object' and length(${c}::text) <= ${sql.raw(String(max))}`;

/** One step of a 'steps' or 'both' level: every enabled row must be met. */
export const communityLevelRequirements = pgTable(
  "community_level_requirements",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    portalId: uuid("portal_id").notNull(),
    levelId: uuid("level_id").notNull(),
    kind: text("kind").notNull(),
    /** module_id / course_id / lesson_id / channel_id / challenge_id / action_key / app_id, event_key; count, days. */
    config: jsonb("config").$type<Record<string, unknown>>().notNull().default({}),
    label: text("label"),
    position: integer("position").notNull().default(0),
    /** Shown in effort-only mode (counts effort, not personal results). */
    effortOnlySafe: boolean("effort_only_safe").notNull().default(true),
    ...timestamps,
  },
  (t) => [
    subFk("community_level_requirements_sub_account_fk", t),
    portalFk("community_level_requirements_portal_fk", t),
    foreignKey({ name: "community_level_requirements_level_fk", columns: [t.levelId, t.portalId], foreignColumns: [communityLevels.id, communityLevels.portalId] }).onDelete("cascade"),
    check("community_level_requirements_kind_check", sql`${t.kind} in (${stepKinds})`),
    check("community_level_requirements_config_check", jsonObject(t.config, 4000)),
    check("community_level_requirements_label_check", sql`${t.label} is null or char_length(btrim(${t.label})) between 1 and 120`),
    check("community_level_requirements_position_check", sql`${t.position} between 0 and 1000`),
    index("community_level_requirements_level_idx").on(t.levelId, t.position),
    index("community_level_requirements_portal_idx").on(t.portalId),
  ],
);

/** Points for posting in one channel (instead of the portal's 'post' rule), and whether a post there checks the member in. */
export const communityChannelPointsRules = pgTable(
  "community_channel_points_rules",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    portalId: uuid("portal_id").notNull(),
    channelId: uuid("channel_id")
      .notNull()
      .references(() => communityChannels.id, { onDelete: "cascade" }),
    points: integer("points").notNull().default(0),
    dailyCap: integer("daily_cap"),
    enabled: boolean("enabled").notNull().default(true),
    /** A member's first post here each day is their daily check-in (once a day, with the button and mini apps). */
    countsAsCheckin: boolean("counts_as_checkin").notNull().default(false),
    ...timestamps,
  },
  (t) => [
    subFk("community_channel_points_rules_sub_account_fk", t),
    portalFk("community_channel_points_rules_portal_fk", t),
    unique("community_channel_points_rules_channel_key").on(t.channelId),
    check("community_channel_points_rules_points_check", sql`${t.points} between 0 and 1000`),
    check("community_channel_points_rules_cap_check", sql`${t.dailyCap} is null or ${t.dailyCap} between 1 and 100000`),
    index("community_channel_points_rules_portal_idx").on(t.portalId),
  ],
);

/** The team's own point actions (e.g. "Shared a win"), given by the team or a mini app; ledger rule_key 'custom:<key>'. */
export const communityCustomPointActions = pgTable(
  "community_custom_point_actions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    portalId: uuid("portal_id").notNull(),
    actionKey: text("action_key").notNull(),
    label: text("label").notNull(),
    description: text("description"),
    points: integer("points").notNull().default(0),
    dailyCap: integer("daily_cap"),
    enabled: boolean("enabled").notNull().default(true),
    isEffortOnly: boolean("is_effort_only").notNull().default(true),
    ...timestamps,
  },
  (t) => [
    subFk("community_custom_point_actions_sub_account_fk", t),
    portalFk("community_custom_point_actions_portal_fk", t),
    unique("community_custom_point_actions_key").on(t.portalId, t.actionKey),
    check("community_custom_point_actions_key_check", sql`${t.actionKey} ~ '^[a-z0-9][a-z0-9_]{1,39}$'`),
    check("community_custom_point_actions_label_check", sql`char_length(btrim(${t.label})) between 1 and 60`),
    check("community_custom_point_actions_description_check", sql`${t.description} is null or char_length(${t.description}) <= 300`),
    check("community_custom_point_actions_points_check", sql`${t.points} between 0 and 1000`),
    check("community_custom_point_actions_cap_check", sql`${t.dailyCap} is null or ${t.dailyCap} between 1 and 100000`),
  ],
);

/** How much of an event's replay a member watched (written by the portal's functions). */
export const communityEventReplayWatches = pgTable(
  "community_event_replay_watches",
  {
    ...tenantColumns,
    eventId: uuid("event_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    firstWatchedAt: timestamp("first_watched_at", { withTimezone: true }).notNull().defaultNow(),
    lastWatchedAt: timestamp("last_watched_at", { withTimezone: true }).notNull().defaultNow(),
    secondsWatched: integer("seconds_watched").notNull().default(0),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ name: "community_event_replay_watches_pkey", columns: [t.eventId, t.contactId] }),
    subFk("community_event_replay_watches_sub_account_fk", t),
    foreignKey({ name: "community_event_replay_watches_event_fk", columns: [t.eventId, t.subAccountId], foreignColumns: [communityEvents.id, communityEvents.subAccountId] }).onDelete("cascade"),
    contactFk("community_event_replay_watches_contact_fk", t),
    check("community_event_replay_watches_seconds_check", sql`${t.secondsWatched} between 0 and 86400`),
    index("community_event_replay_watches_contact_idx").on(t.contactId),
  ],
);

/** Something a member gets on reaching a points total: a badge, a locked channel or lesson, or a note to the team. */
export const communityPointRewards = pgTable(
  "community_point_rewards",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    portalId: uuid("portal_id").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    minPoints: integer("min_points").notNull(),
    rewardType: text("reward_type").notNull(),
    badgeId: uuid("badge_id").references(() => communityBadges.id, { onDelete: "cascade" }),
    channelId: uuid("channel_id").references(() => communityChannels.id, { onDelete: "cascade" }),
    lessonId: uuid("lesson_id").references(() => courseLessons.id, { onDelete: "cascade" }),
    teamMessage: text("team_message"),
    enabled: boolean("enabled").notNull().default(true),
    /** Only points earned from here count automatically; members already past it are granted by a retroactive run. */
    activeFrom: timestamp("active_from", { withTimezone: true }).notNull().defaultNow(),
    /** When the team last granted it to members already past min_points. */
    retroactiveGrantedAt: timestamp("retroactive_granted_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    subFk("community_point_rewards_sub_account_fk", t),
    portalFk("community_point_rewards_portal_fk", t),
    unique("community_point_rewards_id_sub_account_key").on(t.id, t.subAccountId),
    check("community_point_rewards_name_check", sql`char_length(btrim(${t.name})) between 1 and 80`),
    check("community_point_rewards_description_check", sql`${t.description} is null or char_length(${t.description}) <= 500`),
    check("community_point_rewards_points_check", sql`${t.minPoints} between 1 and 100000000`),
    check("community_point_rewards_type_check", sql`${t.rewardType} in ('badge', 'unlock_channel', 'unlock_lesson', 'notify_team')`),
    check(
      "community_point_rewards_target_check",
      sql`(${t.rewardType} = 'badge') = (${t.badgeId} is not null) and (${t.rewardType} = 'unlock_channel') = (${t.channelId} is not null)
        and (${t.rewardType} = 'unlock_lesson') = (${t.lessonId} is not null)`,
    ),
    check("community_point_rewards_message_check", sql`${t.teamMessage} is null or char_length(${t.teamMessage}) <= 500`),
    index("community_point_rewards_portal_idx").on(t.portalId, t.minPoints),
  ],
);

/** A points reward a member holds. */
export const communityMemberRewards = pgTable(
  "community_member_rewards",
  {
    ...tenantColumns,
    rewardId: uuid("reward_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    grantedAt: timestamp("granted_at", { withTimezone: true }).notNull().defaultNow(),
    grantSource: text("grant_source").notNull().default("auto"),
    grantedBy: uuid("granted_by").references(() => profiles.id, { onDelete: "set null" }),
  },
  (t) => [
    primaryKey({ name: "community_member_rewards_pkey", columns: [t.rewardId, t.contactId] }),
    subFk("community_member_rewards_sub_account_fk", t),
    foreignKey({ name: "community_member_rewards_reward_fk", columns: [t.rewardId, t.subAccountId], foreignColumns: [communityPointRewards.id, communityPointRewards.subAccountId] }).onDelete("cascade"),
    contactFk("community_member_rewards_contact_fk", t),
    check("community_member_rewards_source_check", sql`${t.grantSource} in ('auto', 'retroactive', 'manual')`),
    index("community_member_rewards_contact_idx").on(t.contactId),
  ],
);

/** One step of a portal's member journey map, grouped by phase. */
export const communityJourneySteps = pgTable(
  "community_journey_steps",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    portalId: uuid("portal_id").notNull(),
    phaseName: text("phase_name").notNull(),
    title: text("title").notNull(),
    description: text("description"),
    position: integer("position").notNull().default(0),
    /** 'auto' (rule_kind / rule_config, the same checks as level steps) or 'manual' (the member or the team ticks it). */
    completionType: text("completion_type").notNull().default("manual"),
    ruleKind: text("rule_kind"),
    ruleConfig: jsonb("rule_config").$type<Record<string, unknown>>().notNull().default({}),
    /** Shown only to members holding this tier (or a higher one). Same portal (a trigger). */
    requiredTierId: uuid("required_tier_id").references(() => communityTiers.id, { onDelete: "set null" }),
    isEffortOnly: boolean("is_effort_only").notNull().default(true),
    enabled: boolean("enabled").notNull().default(true),
    ...timestamps,
  },
  (t) => [
    subFk("community_journey_steps_sub_account_fk", t),
    portalFk("community_journey_steps_portal_fk", t),
    unique("community_journey_steps_id_sub_account_key").on(t.id, t.subAccountId),
    check("community_journey_steps_phase_check", sql`char_length(btrim(${t.phaseName})) between 1 and 60`),
    check("community_journey_steps_title_check", sql`char_length(btrim(${t.title})) between 1 and 120`),
    check("community_journey_steps_description_check", sql`${t.description} is null or char_length(${t.description}) <= 2000`),
    check("community_journey_steps_position_check", sql`${t.position} between 0 and 10000`),
    check("community_journey_steps_completion_check", sql`${t.completionType} in ('auto', 'manual')`),
    check("community_journey_steps_rule_check", sql`(${t.ruleKind} is null or ${t.ruleKind} in (${stepKinds})) and (${t.completionType} = 'manual' or ${t.ruleKind} is not null)`),
    check("community_journey_steps_config_check", jsonObject(t.ruleConfig, 4000)),
    index("community_journey_steps_portal_idx").on(t.portalId, t.position),
  ],
);

/** Journey steps a member completed. */
export const communityMemberJourneyProgress = pgTable(
  "community_member_journey_progress",
  {
    ...tenantColumns,
    stepId: uuid("step_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }).notNull().defaultNow(),
    completedSource: text("completed_source").notNull().default("auto"),
    completedBy: uuid("completed_by").references(() => profiles.id, { onDelete: "set null" }),
    note: text("note"),
  },
  (t) => [
    primaryKey({ name: "community_member_journey_progress_pkey", columns: [t.stepId, t.contactId] }),
    subFk("community_member_journey_progress_sub_account_fk", t),
    foreignKey({ name: "community_member_journey_progress_step_fk", columns: [t.stepId, t.subAccountId], foreignColumns: [communityJourneySteps.id, communityJourneySteps.subAccountId] }).onDelete("cascade"),
    contactFk("community_member_journey_progress_contact_fk", t),
    check("community_member_journey_progress_source_check", sql`${t.completedSource} in ('auto', 'manual')`),
    check("community_member_journey_progress_note_check", sql`${t.note} is null or char_length(${t.note}) <= 500`),
    index("community_member_journey_progress_contact_idx").on(t.contactId),
  ],
);

/** A built-in mini app of one portal: the team's HTML, CSS and JS, shown sandboxed in the community and courses. */
export const communityApps = pgTable(
  "community_apps",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    portalId: uuid("portal_id").notNull(),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    /** A Lucide icon name or one emoji. */
    icon: text("icon"),
    html: text("html").notNull().default(""),
    css: text("css").notNull().default(""),
    js: text("js").notNull().default(""),
    /** The event keys the app may send (community_app_events); anything else is refused. */
    allowedEvents: text("allowed_events").array().notNull().default(sql`'{}'::text[]`),
    placements: text("placements").array().notNull().default(sql`'{community,courses}'::text[]`),
    status: text("status").notNull().default("draft"),
    version: integer("version").notNull().default(1),
    ...timestamps,
  },
  (t) => [
    subFk("community_apps_sub_account_fk", t),
    portalFk("community_apps_portal_fk", t),
    unique("community_apps_slug_key").on(t.portalId, t.slug),
    unique("community_apps_id_sub_account_key").on(t.id, t.subAccountId),
    unique("community_apps_id_portal_key").on(t.id, t.portalId),
    check("community_apps_slug_check", sql`${t.slug} ~ '^[a-z0-9][a-z0-9-]{1,59}$'`),
    check("community_apps_name_check", sql`char_length(btrim(${t.name})) between 1 and 80`),
    check("community_apps_description_check", sql`${t.description} is null or char_length(${t.description}) <= 500`),
    check("community_apps_icon_check", sql`${t.icon} is null or char_length(${t.icon}) between 1 and 40`),
    check("community_apps_code_check", sql`length(${t.html}) <= 200000 and length(${t.css}) <= 100000 and length(${t.js}) <= 200000`),
    check(
      "community_apps_events_check",
      sql`cardinality(${t.allowedEvents}) <= 50 and array_position(${t.allowedEvents}, null) is null
        and (cardinality(${t.allowedEvents}) = 0 or array_to_string(${t.allowedEvents}, ',') ~ '^[a-z0-9_.:-]{1,60}(,[a-z0-9_.:-]{1,60})*$')`,
    ),
    check("community_apps_placements_check", sql`${t.placements} <@ '{community,courses}'::text[] and array_position(${t.placements}, null) is null`),
    check("community_apps_status_check", sql`${t.status} in ('draft', 'published', 'archived')`),
    check("community_apps_version_check", sql`${t.version} between 1 and 1000000`),
    index("community_apps_portal_idx").on(t.portalId, t.status),
  ],
);

/** Tiers that may open an app (none: every member of the portal). Same portal, by the foreign keys. */
export const communityAppTiers = pgTable(
  "community_app_tiers",
  {
    ...tenantColumns,
    portalId: uuid("portal_id").notNull(),
    appId: uuid("app_id").notNull(),
    tierId: uuid("tier_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "community_app_tiers_pkey", columns: [t.appId, t.tierId] }),
    subFk("community_app_tiers_sub_account_fk", t),
    portalFk("community_app_tiers_portal_fk", t),
    foreignKey({ name: "community_app_tiers_app_fk", columns: [t.appId, t.portalId], foreignColumns: [communityApps.id, communityApps.portalId] }).onDelete("cascade"),
    foreignKey({ name: "community_app_tiers_tier_fk", columns: [t.tierId, t.portalId], foreignColumns: [communityTiers.id, communityTiers.portalId] }).onDelete("cascade"),
    index("community_app_tiers_tier_idx").on(t.tierId),
  ],
);

/** A member's saved state in a mini app, by key (written by the portal's functions; 16 KB a key). */
export const communityAppState = pgTable(
  "community_app_state",
  {
    ...tenantColumns,
    appId: uuid("app_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    stateKey: text("state_key").notNull(),
    value: jsonb("value").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "community_app_state_pkey", columns: [t.appId, t.contactId, t.stateKey] }),
    subFk("community_app_state_sub_account_fk", t),
    foreignKey({ name: "community_app_state_app_fk", columns: [t.appId, t.subAccountId], foreignColumns: [communityApps.id, communityApps.subAccountId] }).onDelete("cascade"),
    contactFk("community_app_state_contact_fk", t),
    check("community_app_state_key_check", sql`${t.stateKey} ~ '^[A-Za-z0-9_.:-]{1,80}$'`),
    check("community_app_state_value_check", sql`length(${t.value}::text) <= 16384`),
    index("community_app_state_contact_idx").on(t.contactId),
  ],
);

/** Events a mini app sent for a member (allowed_events only), on the account's day; used by 'app_event' steps. */
export const communityAppEvents = pgTable(
  "community_app_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    appId: uuid("app_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    eventKey: text("event_key").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    day: date("day").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    subFk("community_app_events_sub_account_fk", t),
    foreignKey({ name: "community_app_events_app_fk", columns: [t.appId, t.subAccountId], foreignColumns: [communityApps.id, communityApps.subAccountId] }).onDelete("cascade"),
    contactFk("community_app_events_contact_fk", t),
    check("community_app_events_key_check", sql`${t.eventKey} ~ '^[a-z0-9_.:-]{1,60}$'`),
    check("community_app_events_payload_check", jsonObject(t.payload, 4000)),
    index("community_app_events_member_idx").on(t.appId, t.contactId, t.eventKey, t.day),
    index("community_app_events_contact_idx").on(t.contactId),
  ],
);
