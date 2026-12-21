CREATE TABLE "community_app_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"app_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"event_key" text NOT NULL,
	"payload" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"day" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_app_events_key_check" CHECK ("community_app_events"."event_key" ~ '^[a-z0-9_.:-]{1,60}$'),
	CONSTRAINT "community_app_events_payload_check" CHECK (jsonb_typeof("community_app_events"."payload") = 'object' and length("community_app_events"."payload"::text) <= 4000)
);
--> statement-breakpoint
CREATE TABLE "community_app_state" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"app_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"state_key" text NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_app_state_pkey" PRIMARY KEY("app_id","contact_id","state_key"),
	CONSTRAINT "community_app_state_key_check" CHECK ("community_app_state"."state_key" ~ '^[A-Za-z0-9_.:-]{1,80}$'),
	CONSTRAINT "community_app_state_value_check" CHECK (length("community_app_state"."value"::text) <= 16384)
);
--> statement-breakpoint
CREATE TABLE "community_app_tiers" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"portal_id" uuid NOT NULL,
	"app_id" uuid NOT NULL,
	"tier_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_app_tiers_pkey" PRIMARY KEY("app_id","tier_id")
);
--> statement-breakpoint
CREATE TABLE "community_apps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"portal_id" uuid NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"icon" text,
	"html" text DEFAULT '' NOT NULL,
	"css" text DEFAULT '' NOT NULL,
	"js" text DEFAULT '' NOT NULL,
	"allowed_events" text[] DEFAULT '{}'::text[] NOT NULL,
	"placements" text[] DEFAULT '{community,courses}'::text[] NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_apps_slug_key" UNIQUE("portal_id","slug"),
	CONSTRAINT "community_apps_id_sub_account_key" UNIQUE("id","sub_account_id"),
	CONSTRAINT "community_apps_id_portal_key" UNIQUE("id","portal_id"),
	CONSTRAINT "community_apps_slug_check" CHECK ("community_apps"."slug" ~ '^[a-z0-9][a-z0-9-]{1,59}$'),
	CONSTRAINT "community_apps_name_check" CHECK (char_length(btrim("community_apps"."name")) between 1 and 80),
	CONSTRAINT "community_apps_description_check" CHECK ("community_apps"."description" is null or char_length("community_apps"."description") <= 500),
	CONSTRAINT "community_apps_icon_check" CHECK ("community_apps"."icon" is null or char_length("community_apps"."icon") between 1 and 40),
	CONSTRAINT "community_apps_code_check" CHECK (length("community_apps"."html") <= 200000 and length("community_apps"."css") <= 100000 and length("community_apps"."js") <= 200000),
	CONSTRAINT "community_apps_events_check" CHECK (cardinality("community_apps"."allowed_events") <= 50 and array_position("community_apps"."allowed_events", null) is null
        and (cardinality("community_apps"."allowed_events") = 0 or array_to_string("community_apps"."allowed_events", ',') ~ '^[a-z0-9_.:-]{1,60}(,[a-z0-9_.:-]{1,60})*$')),
	CONSTRAINT "community_apps_placements_check" CHECK ("community_apps"."placements" <@ '{community,courses}'::text[] and array_position("community_apps"."placements", null) is null),
	CONSTRAINT "community_apps_status_check" CHECK ("community_apps"."status" in ('draft', 'published', 'archived')),
	CONSTRAINT "community_apps_version_check" CHECK ("community_apps"."version" between 1 and 1000000)
);
--> statement-breakpoint
CREATE TABLE "community_channel_points_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"portal_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"points" integer DEFAULT 0 NOT NULL,
	"daily_cap" integer,
	"enabled" boolean DEFAULT true NOT NULL,
	"counts_as_checkin" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_channel_points_rules_channel_key" UNIQUE("channel_id"),
	CONSTRAINT "community_channel_points_rules_points_check" CHECK ("community_channel_points_rules"."points" between 0 and 1000),
	CONSTRAINT "community_channel_points_rules_cap_check" CHECK ("community_channel_points_rules"."daily_cap" is null or "community_channel_points_rules"."daily_cap" between 1 and 100000)
);
--> statement-breakpoint
CREATE TABLE "community_custom_point_actions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"portal_id" uuid NOT NULL,
	"action_key" text NOT NULL,
	"label" text NOT NULL,
	"description" text,
	"points" integer DEFAULT 0 NOT NULL,
	"daily_cap" integer,
	"enabled" boolean DEFAULT true NOT NULL,
	"is_effort_only" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_custom_point_actions_key" UNIQUE("portal_id","action_key"),
	CONSTRAINT "community_custom_point_actions_key_check" CHECK ("community_custom_point_actions"."action_key" ~ '^[a-z0-9][a-z0-9_]{1,39}$'),
	CONSTRAINT "community_custom_point_actions_label_check" CHECK (char_length(btrim("community_custom_point_actions"."label")) between 1 and 60),
	CONSTRAINT "community_custom_point_actions_description_check" CHECK ("community_custom_point_actions"."description" is null or char_length("community_custom_point_actions"."description") <= 300),
	CONSTRAINT "community_custom_point_actions_points_check" CHECK ("community_custom_point_actions"."points" between 0 and 1000),
	CONSTRAINT "community_custom_point_actions_cap_check" CHECK ("community_custom_point_actions"."daily_cap" is null or "community_custom_point_actions"."daily_cap" between 1 and 100000)
);
--> statement-breakpoint
CREATE TABLE "community_event_replay_watches" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"first_watched_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_watched_at" timestamp with time zone DEFAULT now() NOT NULL,
	"seconds_watched" integer DEFAULT 0 NOT NULL,
	"completed_at" timestamp with time zone,
	CONSTRAINT "community_event_replay_watches_pkey" PRIMARY KEY("event_id","contact_id"),
	CONSTRAINT "community_event_replay_watches_seconds_check" CHECK ("community_event_replay_watches"."seconds_watched" between 0 and 86400)
);
--> statement-breakpoint
CREATE TABLE "community_journey_steps" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"portal_id" uuid NOT NULL,
	"phase_name" text NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"position" integer DEFAULT 0 NOT NULL,
	"completion_type" text DEFAULT 'manual' NOT NULL,
	"rule_kind" text,
	"rule_config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"required_tier_id" uuid,
	"is_effort_only" boolean DEFAULT true NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_journey_steps_id_sub_account_key" UNIQUE("id","sub_account_id"),
	CONSTRAINT "community_journey_steps_phase_check" CHECK (char_length(btrim("community_journey_steps"."phase_name")) between 1 and 60),
	CONSTRAINT "community_journey_steps_title_check" CHECK (char_length(btrim("community_journey_steps"."title")) between 1 and 120),
	CONSTRAINT "community_journey_steps_description_check" CHECK ("community_journey_steps"."description" is null or char_length("community_journey_steps"."description") <= 2000),
	CONSTRAINT "community_journey_steps_position_check" CHECK ("community_journey_steps"."position" between 0 and 10000),
	CONSTRAINT "community_journey_steps_completion_check" CHECK ("community_journey_steps"."completion_type" in ('auto', 'manual')),
	CONSTRAINT "community_journey_steps_rule_check" CHECK (("community_journey_steps"."rule_kind" is null or "community_journey_steps"."rule_kind" in ('module_completed', 'course_completed', 'lesson_completed', 'channel_post_count', 'checkin_streak', 'activity_streak', 'events_attended', 'challenge_completed', 'custom_action', 'app_event')) and ("community_journey_steps"."completion_type" = 'manual' or "community_journey_steps"."rule_kind" is not null)),
	CONSTRAINT "community_journey_steps_config_check" CHECK (jsonb_typeof("community_journey_steps"."rule_config") = 'object' and length("community_journey_steps"."rule_config"::text) <= 4000)
);
--> statement-breakpoint
CREATE TABLE "community_level_requirements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"portal_id" uuid NOT NULL,
	"level_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"label" text,
	"position" integer DEFAULT 0 NOT NULL,
	"effort_only_safe" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_level_requirements_kind_check" CHECK ("community_level_requirements"."kind" in ('module_completed', 'course_completed', 'lesson_completed', 'channel_post_count', 'checkin_streak', 'activity_streak', 'events_attended', 'challenge_completed', 'custom_action', 'app_event')),
	CONSTRAINT "community_level_requirements_config_check" CHECK (jsonb_typeof("community_level_requirements"."config") = 'object' and length("community_level_requirements"."config"::text) <= 4000),
	CONSTRAINT "community_level_requirements_label_check" CHECK ("community_level_requirements"."label" is null or char_length(btrim("community_level_requirements"."label")) between 1 and 120),
	CONSTRAINT "community_level_requirements_position_check" CHECK ("community_level_requirements"."position" between 0 and 1000)
);
--> statement-breakpoint
CREATE TABLE "community_member_journey_progress" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"step_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"completed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_source" text DEFAULT 'auto' NOT NULL,
	"completed_by" uuid,
	"note" text,
	CONSTRAINT "community_member_journey_progress_pkey" PRIMARY KEY("step_id","contact_id"),
	CONSTRAINT "community_member_journey_progress_source_check" CHECK ("community_member_journey_progress"."completed_source" in ('auto', 'manual')),
	CONSTRAINT "community_member_journey_progress_note_check" CHECK ("community_member_journey_progress"."note" is null or char_length("community_member_journey_progress"."note") <= 500)
);
--> statement-breakpoint
CREATE TABLE "community_member_rewards" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"reward_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"grant_source" text DEFAULT 'auto' NOT NULL,
	"granted_by" uuid,
	CONSTRAINT "community_member_rewards_pkey" PRIMARY KEY("reward_id","contact_id"),
	CONSTRAINT "community_member_rewards_source_check" CHECK ("community_member_rewards"."grant_source" in ('auto', 'retroactive', 'manual'))
);
--> statement-breakpoint
CREATE TABLE "community_point_rewards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"portal_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"min_points" integer NOT NULL,
	"reward_type" text NOT NULL,
	"badge_id" uuid,
	"channel_id" uuid,
	"lesson_id" uuid,
	"team_message" text,
	"enabled" boolean DEFAULT true NOT NULL,
	"active_from" timestamp with time zone DEFAULT now() NOT NULL,
	"retroactive_granted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_point_rewards_id_sub_account_key" UNIQUE("id","sub_account_id"),
	CONSTRAINT "community_point_rewards_name_check" CHECK (char_length(btrim("community_point_rewards"."name")) between 1 and 80),
	CONSTRAINT "community_point_rewards_description_check" CHECK ("community_point_rewards"."description" is null or char_length("community_point_rewards"."description") <= 500),
	CONSTRAINT "community_point_rewards_points_check" CHECK ("community_point_rewards"."min_points" between 1 and 100000000),
	CONSTRAINT "community_point_rewards_type_check" CHECK ("community_point_rewards"."reward_type" in ('badge', 'unlock_channel', 'unlock_lesson', 'notify_team')),
	CONSTRAINT "community_point_rewards_target_check" CHECK (("community_point_rewards"."reward_type" = 'badge') = ("community_point_rewards"."badge_id" is not null) and ("community_point_rewards"."reward_type" = 'unlock_channel') = ("community_point_rewards"."channel_id" is not null)
        and ("community_point_rewards"."reward_type" = 'unlock_lesson') = ("community_point_rewards"."lesson_id" is not null)),
	CONSTRAINT "community_point_rewards_message_check" CHECK ("community_point_rewards"."team_message" is null or char_length("community_point_rewards"."team_message") <= 500)
);
--> statement-breakpoint
ALTER TABLE "courses" DROP CONSTRAINT "courses_unlock_level_check";--> statement-breakpoint
ALTER TABLE "community_course_access" DROP CONSTRAINT "community_course_access_level_check";--> statement-breakpoint
ALTER TABLE "team_notifications" DROP CONSTRAINT "team_notifications_kind_check";--> statement-breakpoint
ALTER TABLE "community_points_rules" DROP CONSTRAINT "community_points_rules_rule_check";--> statement-breakpoint
ALTER TABLE "course_lessons" ADD COLUMN "reward_locked" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "community_channels" ADD COLUMN "read_lock_mode" text DEFAULT 'none' NOT NULL;--> statement-breakpoint
ALTER TABLE "community_channels" ADD COLUMN "read_tier_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL;--> statement-breakpoint
ALTER TABLE "community_checkins" ADD COLUMN "source" text DEFAULT 'button' NOT NULL;--> statement-breakpoint
ALTER TABLE "community_event_attendance" ADD COLUMN "source" text DEFAULT 'youtube_live' NOT NULL;--> statement-breakpoint
ALTER TABLE "community_event_attendance" ADD COLUMN "marked_by" uuid;--> statement-breakpoint
ALTER TABLE "community_event_attendance" ADD COLUMN "note" text;--> statement-breakpoint
ALTER TABLE "community_levels" ADD COLUMN "unlock_mode" text DEFAULT 'points' NOT NULL;--> statement-breakpoint
ALTER TABLE "community_levels" ADD COLUMN "required_tier_id" uuid;--> statement-breakpoint
ALTER TABLE "community_levels" ADD CONSTRAINT "community_levels_id_portal_key" UNIQUE("id","portal_id");--> statement-breakpoint
ALTER TABLE "community_app_events" ADD CONSTRAINT "community_app_events_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_app_events" ADD CONSTRAINT "community_app_events_app_fk" FOREIGN KEY ("app_id","sub_account_id") REFERENCES "public"."community_apps"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_app_events" ADD CONSTRAINT "community_app_events_contact_fk" FOREIGN KEY ("contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_app_state" ADD CONSTRAINT "community_app_state_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_app_state" ADD CONSTRAINT "community_app_state_app_fk" FOREIGN KEY ("app_id","sub_account_id") REFERENCES "public"."community_apps"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_app_state" ADD CONSTRAINT "community_app_state_contact_fk" FOREIGN KEY ("contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_app_tiers" ADD CONSTRAINT "community_app_tiers_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_app_tiers" ADD CONSTRAINT "community_app_tiers_portal_fk" FOREIGN KEY ("portal_id","sub_account_id") REFERENCES "public"."portals"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_app_tiers" ADD CONSTRAINT "community_app_tiers_app_fk" FOREIGN KEY ("app_id","portal_id") REFERENCES "public"."community_apps"("id","portal_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_app_tiers" ADD CONSTRAINT "community_app_tiers_tier_fk" FOREIGN KEY ("tier_id","portal_id") REFERENCES "public"."community_tiers"("id","portal_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_apps" ADD CONSTRAINT "community_apps_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_apps" ADD CONSTRAINT "community_apps_portal_fk" FOREIGN KEY ("portal_id","sub_account_id") REFERENCES "public"."portals"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_channel_points_rules" ADD CONSTRAINT "community_channel_points_rules_channel_id_community_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."community_channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_channel_points_rules" ADD CONSTRAINT "community_channel_points_rules_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_channel_points_rules" ADD CONSTRAINT "community_channel_points_rules_portal_fk" FOREIGN KEY ("portal_id","sub_account_id") REFERENCES "public"."portals"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_custom_point_actions" ADD CONSTRAINT "community_custom_point_actions_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_custom_point_actions" ADD CONSTRAINT "community_custom_point_actions_portal_fk" FOREIGN KEY ("portal_id","sub_account_id") REFERENCES "public"."portals"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_event_replay_watches" ADD CONSTRAINT "community_event_replay_watches_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_event_replay_watches" ADD CONSTRAINT "community_event_replay_watches_event_fk" FOREIGN KEY ("event_id","sub_account_id") REFERENCES "public"."community_events"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_event_replay_watches" ADD CONSTRAINT "community_event_replay_watches_contact_fk" FOREIGN KEY ("contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_journey_steps" ADD CONSTRAINT "community_journey_steps_required_tier_id_community_tiers_id_fk" FOREIGN KEY ("required_tier_id") REFERENCES "public"."community_tiers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_journey_steps" ADD CONSTRAINT "community_journey_steps_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_journey_steps" ADD CONSTRAINT "community_journey_steps_portal_fk" FOREIGN KEY ("portal_id","sub_account_id") REFERENCES "public"."portals"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_level_requirements" ADD CONSTRAINT "community_level_requirements_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_level_requirements" ADD CONSTRAINT "community_level_requirements_portal_fk" FOREIGN KEY ("portal_id","sub_account_id") REFERENCES "public"."portals"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_level_requirements" ADD CONSTRAINT "community_level_requirements_level_fk" FOREIGN KEY ("level_id","portal_id") REFERENCES "public"."community_levels"("id","portal_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_member_journey_progress" ADD CONSTRAINT "community_member_journey_progress_completed_by_profiles_id_fk" FOREIGN KEY ("completed_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_member_journey_progress" ADD CONSTRAINT "community_member_journey_progress_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_member_journey_progress" ADD CONSTRAINT "community_member_journey_progress_step_fk" FOREIGN KEY ("step_id","sub_account_id") REFERENCES "public"."community_journey_steps"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_member_journey_progress" ADD CONSTRAINT "community_member_journey_progress_contact_fk" FOREIGN KEY ("contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_member_rewards" ADD CONSTRAINT "community_member_rewards_granted_by_profiles_id_fk" FOREIGN KEY ("granted_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_member_rewards" ADD CONSTRAINT "community_member_rewards_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_member_rewards" ADD CONSTRAINT "community_member_rewards_reward_fk" FOREIGN KEY ("reward_id","sub_account_id") REFERENCES "public"."community_point_rewards"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_member_rewards" ADD CONSTRAINT "community_member_rewards_contact_fk" FOREIGN KEY ("contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_point_rewards" ADD CONSTRAINT "community_point_rewards_badge_id_community_badges_id_fk" FOREIGN KEY ("badge_id") REFERENCES "public"."community_badges"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_point_rewards" ADD CONSTRAINT "community_point_rewards_channel_id_community_channels_id_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."community_channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_point_rewards" ADD CONSTRAINT "community_point_rewards_lesson_id_course_lessons_id_fk" FOREIGN KEY ("lesson_id") REFERENCES "public"."course_lessons"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_point_rewards" ADD CONSTRAINT "community_point_rewards_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_point_rewards" ADD CONSTRAINT "community_point_rewards_portal_fk" FOREIGN KEY ("portal_id","sub_account_id") REFERENCES "public"."portals"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "community_app_events_member_idx" ON "community_app_events" USING btree ("app_id","contact_id","event_key","day");--> statement-breakpoint
CREATE INDEX "community_app_events_contact_idx" ON "community_app_events" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "community_app_state_contact_idx" ON "community_app_state" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "community_app_tiers_tier_idx" ON "community_app_tiers" USING btree ("tier_id");--> statement-breakpoint
CREATE INDEX "community_apps_portal_idx" ON "community_apps" USING btree ("portal_id","status");--> statement-breakpoint
CREATE INDEX "community_channel_points_rules_portal_idx" ON "community_channel_points_rules" USING btree ("portal_id");--> statement-breakpoint
CREATE INDEX "community_event_replay_watches_contact_idx" ON "community_event_replay_watches" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "community_journey_steps_portal_idx" ON "community_journey_steps" USING btree ("portal_id","position");--> statement-breakpoint
CREATE INDEX "community_level_requirements_level_idx" ON "community_level_requirements" USING btree ("level_id","position");--> statement-breakpoint
CREATE INDEX "community_level_requirements_portal_idx" ON "community_level_requirements" USING btree ("portal_id");--> statement-breakpoint
CREATE INDEX "community_member_journey_progress_contact_idx" ON "community_member_journey_progress" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "community_member_rewards_contact_idx" ON "community_member_rewards" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "community_point_rewards_portal_idx" ON "community_point_rewards" USING btree ("portal_id","min_points");--> statement-breakpoint
ALTER TABLE "community_event_attendance" ADD CONSTRAINT "community_event_attendance_marked_by_profiles_id_fk" FOREIGN KEY ("marked_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_levels" ADD CONSTRAINT "community_levels_required_tier_id_community_tiers_id_fk" FOREIGN KEY ("required_tier_id") REFERENCES "public"."community_tiers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "courses" ADD CONSTRAINT "courses_unlock_level_check" CHECK ("courses"."unlock_level" is null or "courses"."unlock_level" between 2 and 20);--> statement-breakpoint
ALTER TABLE "community_channels" ADD CONSTRAINT "community_channels_read_lock_check" CHECK ("community_channels"."read_lock_mode" in ('none', 'points_reward', 'tier'));--> statement-breakpoint
ALTER TABLE "community_channels" ADD CONSTRAINT "community_channels_read_tiers_check" CHECK (cardinality("community_channels"."read_tier_ids") <= 50 and array_position("community_channels"."read_tier_ids", null) is null);--> statement-breakpoint
ALTER TABLE "community_course_access" ADD CONSTRAINT "community_course_access_level_check" CHECK (("community_course_access"."mode" = 'level') = ("community_course_access"."level" is not null) and ("community_course_access"."level" is null or "community_course_access"."level" between 2 and 20));--> statement-breakpoint
ALTER TABLE "team_notifications" ADD CONSTRAINT "team_notifications_kind_check" CHECK ("team_notifications"."kind" in ('whatsapp_qr_unlinked', 'social_post_failed', 'social_approval_requested', 'social_approval_decided', 'note_mention', 'doc_mention', 'doc_comment', 'assignment_submitted', 'onboarding_complete', 'intake_submitted', 'community_reward'));--> statement-breakpoint
ALTER TABLE "community_checkins" ADD CONSTRAINT "community_checkins_source_check" CHECK ("community_checkins"."source" in ('button', 'channel_post', 'app_event'));--> statement-breakpoint
ALTER TABLE "community_event_attendance" ADD CONSTRAINT "community_event_attendance_source_check" CHECK ("community_event_attendance"."source" in ('youtube_live', 'join_click', 'manual'));--> statement-breakpoint
ALTER TABLE "community_event_attendance" ADD CONSTRAINT "community_event_attendance_note_check" CHECK ("community_event_attendance"."note" is null or char_length("community_event_attendance"."note") <= 200);--> statement-breakpoint
ALTER TABLE "community_levels" ADD CONSTRAINT "community_levels_unlock_mode_check" CHECK ("community_levels"."unlock_mode" in ('points', 'steps', 'both'));--> statement-breakpoint
ALTER TABLE "community_levels" ADD CONSTRAINT "community_levels_first_check" CHECK ("community_levels"."level" > 1 or ("community_levels"."unlock_mode" = 'points' and "community_levels"."required_tier_id" is null));--> statement-breakpoint
ALTER TABLE "community_points_rules" ADD CONSTRAINT "community_points_rules_rule_check" CHECK ("community_points_rules"."rule_key" in ('post', 'comment', 'like_received', 'lesson_completed', 'daily_check_in', 'event_rsvp', 'event_attended', 'challenge_task_done', 'challenge_completed', 'intro_post', 'module_completed', 'course_completed', 'replay_watched'));