CREATE TABLE "community_badges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"portal_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"icon" text,
	"color" text,
	"image_url" text,
	"criteria" text NOT NULL,
	"threshold" integer,
	"enabled" boolean DEFAULT true NOT NULL,
	"builtin_key" text,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_badges_id_sub_account_key" UNIQUE("id","sub_account_id"),
	CONSTRAINT "community_badges_builtin_key" UNIQUE("portal_id","builtin_key"),
	CONSTRAINT "community_badges_name_check" CHECK (char_length(btrim("community_badges"."name")) between 1 and 60),
	CONSTRAINT "community_badges_description_check" CHECK ("community_badges"."description" is null or char_length("community_badges"."description") <= 300),
	CONSTRAINT "community_badges_icon_check" CHECK ("community_badges"."icon" is null or char_length("community_badges"."icon") between 1 and 40),
	CONSTRAINT "community_badges_color_check" CHECK ("community_badges"."color" is null or "community_badges"."color" ~ '^#[0-9a-f]{6}$'),
	CONSTRAINT "community_badges_image_check" CHECK ("community_badges"."image_url" is null or ("community_badges"."image_url" ~ '^https://[^[:space:]"<>]+$' and length("community_badges"."image_url") <= 1000)),
	CONSTRAINT "community_badges_criteria_check" CHECK ("community_badges"."criteria" in ('points', 'level', 'streak', 'posts', 'comments', 'lessons', 'challenges', 'events', 'manual')),
	CONSTRAINT "community_badges_threshold_check" CHECK (("community_badges"."criteria" = 'manual' and "community_badges"."threshold" is null) or ("community_badges"."criteria" <> 'manual' and "community_badges"."threshold" between 1 and 100000000)),
	CONSTRAINT "community_badges_builtin_check" CHECK ("community_badges"."builtin_key" is null or "community_badges"."builtin_key" in ('streak_7', 'streak_21', 'streak_45'))
);
--> statement-breakpoint
CREATE TABLE "community_challenge_checkins" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"challenge_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"task_id" uuid NOT NULL,
	"day" date NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_challenge_checkins_pkey" PRIMARY KEY("challenge_id","contact_id","task_id"),
	CONSTRAINT "community_challenge_checkins_note_check" CHECK ("community_challenge_checkins"."note" is null or char_length("community_challenge_checkins"."note") <= 280)
);
--> statement-breakpoint
CREATE TABLE "community_challenge_members" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"challenge_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_challenge_members_pkey" PRIMARY KEY("challenge_id","contact_id")
);
--> statement-breakpoint
CREATE TABLE "community_challenge_tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"challenge_id" uuid NOT NULL,
	"day" integer NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_challenge_tasks_id_challenge_key" UNIQUE("id","challenge_id"),
	CONSTRAINT "community_challenge_tasks_day_check" CHECK ("community_challenge_tasks"."day" between 1 and 365),
	CONSTRAINT "community_challenge_tasks_title_check" CHECK (char_length(btrim("community_challenge_tasks"."title")) between 1 and 200),
	CONSTRAINT "community_challenge_tasks_description_check" CHECK ("community_challenge_tasks"."description" is null or char_length("community_challenge_tasks"."description") <= 2000)
);
--> statement-breakpoint
CREATE TABLE "community_challenges" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"portal_id" uuid NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"cover_url" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"starts_on" date NOT NULL,
	"days" integer NOT NULL,
	"allow_notes" boolean DEFAULT false NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_challenges_id_sub_account_key" UNIQUE("id","sub_account_id"),
	CONSTRAINT "community_challenges_title_check" CHECK (char_length(btrim("community_challenges"."title")) between 1 and 120),
	CONSTRAINT "community_challenges_description_check" CHECK ("community_challenges"."description" is null or char_length("community_challenges"."description") <= 5000),
	CONSTRAINT "community_challenges_cover_check" CHECK ("community_challenges"."cover_url" is null or ("community_challenges"."cover_url" ~ '^https://[^[:space:]"<>]+$' and length("community_challenges"."cover_url") <= 1000)),
	CONSTRAINT "community_challenges_status_check" CHECK ("community_challenges"."status" in ('draft', 'published', 'archived')),
	CONSTRAINT "community_challenges_days_check" CHECK ("community_challenges"."days" between 1 and 365)
);
--> statement-breakpoint
CREATE TABLE "community_checkins" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"portal_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"day" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_checkins_pkey" PRIMARY KEY("portal_id","contact_id","day")
);
--> statement-breakpoint
CREATE TABLE "community_engagement_settings" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"portal_id" uuid PRIMARY KEY NOT NULL,
	"widgets" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"replay_channel_id" uuid,
	"recordings_page" boolean DEFAULT false NOT NULL,
	"checkins_enabled" boolean DEFAULT true NOT NULL,
	"badges_seeded" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_engagement_settings_widgets_check" CHECK (jsonb_typeof("community_engagement_settings"."widgets") = 'object' and length("community_engagement_settings"."widgets"::text) <= 20000)
);
--> statement-breakpoint
CREATE TABLE "community_event_attendance" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"occurs_at" timestamp with time zone NOT NULL,
	"first_seen" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen" timestamp with time zone DEFAULT now() NOT NULL,
	"seconds" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "community_event_attendance_pkey" PRIMARY KEY("event_id","contact_id","occurs_at"),
	CONSTRAINT "community_event_attendance_seconds_check" CHECK ("community_event_attendance"."seconds" between 0 and 86400)
);
--> statement-breakpoint
CREATE TABLE "community_event_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"occurs_at" timestamp with time zone NOT NULL,
	"contact_id" uuid,
	"author_user_id" uuid,
	"kind" text DEFAULT 'chat' NOT NULL,
	"body" text NOT NULL,
	"answered" boolean DEFAULT false NOT NULL,
	"hidden" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_event_messages_kind_check" CHECK ("community_event_messages"."kind" in ('chat', 'question')),
	CONSTRAINT "community_event_messages_body_check" CHECK (char_length(btrim("community_event_messages"."body")) between 1 and 500)
);
--> statement-breakpoint
CREATE TABLE "community_event_rsvps" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"occurs_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_event_rsvps_pkey" PRIMARY KEY("event_id","contact_id","occurs_at")
);
--> statement-breakpoint
CREATE TABLE "community_funnel_events" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "community_funnel_events_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"portal_id" uuid NOT NULL,
	"contact_id" uuid,
	"step" text NOT NULL,
	"tier_id" uuid,
	"ref" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_funnel_events_step_check" CHECK ("community_funnel_events"."step" in ('locked_view', 'upgrade_view', 'checkout_start', 'purchase')),
	CONSTRAINT "community_funnel_events_ref_check" CHECK ("community_funnel_events"."ref" is null or char_length("community_funnel_events"."ref") <= 200)
);
--> statement-breakpoint
CREATE TABLE "community_leaderboard_prefs" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"portal_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"hide_name" boolean DEFAULT false NOT NULL,
	"last_level_seen" integer DEFAULT 1 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_leaderboard_prefs_pkey" PRIMARY KEY("portal_id","contact_id"),
	CONSTRAINT "community_leaderboard_prefs_level_check" CHECK ("community_leaderboard_prefs"."last_level_seen" between 1 and 20)
);
--> statement-breakpoint
CREATE TABLE "community_levels" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"portal_id" uuid NOT NULL,
	"level" integer NOT NULL,
	"name" text NOT NULL,
	"icon" text,
	"min_points" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_levels_key" UNIQUE("portal_id","level"),
	CONSTRAINT "community_levels_level_check" CHECK ("community_levels"."level" between 1 and 20),
	CONSTRAINT "community_levels_name_check" CHECK (char_length(btrim("community_levels"."name")) between 1 and 40),
	CONSTRAINT "community_levels_icon_check" CHECK ("community_levels"."icon" is null or char_length("community_levels"."icon") between 1 and 40),
	CONSTRAINT "community_levels_points_check" CHECK ("community_levels"."min_points" between 0 and 100000000 and ("community_levels"."level" > 1 or "community_levels"."min_points" = 0))
);
--> statement-breakpoint
CREATE TABLE "community_member_badges" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"badge_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"portal_id" uuid NOT NULL,
	"awarded_by" uuid,
	"automatic" boolean DEFAULT true NOT NULL,
	"seen_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_member_badges_pkey" PRIMARY KEY("badge_id","contact_id")
);
--> statement-breakpoint
CREATE TABLE "community_member_streaks" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"portal_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"current" integer DEFAULT 0 NOT NULL,
	"longest" integer DEFAULT 0 NOT NULL,
	"last_day" date,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_member_streaks_pkey" PRIMARY KEY("portal_id","contact_id","kind"),
	CONSTRAINT "community_member_streaks_kind_check" CHECK ("community_member_streaks"."kind" in ('activity', 'checkin'))
);
--> statement-breakpoint
CREATE TABLE "community_points_daily" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"portal_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"day" date NOT NULL,
	"points" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "community_points_daily_pkey" PRIMARY KEY("portal_id","contact_id","day")
);
--> statement-breakpoint
CREATE TABLE "community_points_grandfather" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"portal_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"points" integer NOT NULL,
	"level" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_points_grandfather_pkey" PRIMARY KEY("portal_id","contact_id")
);
--> statement-breakpoint
CREATE TABLE "community_points_ledger" (
	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "community_points_ledger_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"portal_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"rule_key" text NOT NULL,
	"points" integer NOT NULL,
	"source_type" text NOT NULL,
	"source_id" uuid,
	"source_key" text,
	"day" date NOT NULL,
	"note" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_points_ledger_points_check" CHECK ("community_points_ledger"."points" between -100000 and 100000 and "community_points_ledger"."points" <> 0),
	CONSTRAINT "community_points_ledger_note_check" CHECK ("community_points_ledger"."note" is null or char_length("community_points_ledger"."note") <= 200),
	CONSTRAINT "community_points_ledger_source_key_check" CHECK ("community_points_ledger"."source_key" is null or char_length("community_points_ledger"."source_key") <= 100)
);
--> statement-breakpoint
CREATE TABLE "community_points_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"portal_id" uuid NOT NULL,
	"rule_key" text NOT NULL,
	"label" text NOT NULL,
	"points" integer NOT NULL,
	"daily_cap" integer,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_points_rules_key" UNIQUE("portal_id","rule_key"),
	CONSTRAINT "community_points_rules_rule_check" CHECK ("community_points_rules"."rule_key" in ('post', 'comment', 'like_received', 'lesson_completed', 'daily_check_in', 'event_rsvp', 'event_attended', 'challenge_task_done', 'challenge_completed')),
	CONSTRAINT "community_points_rules_label_check" CHECK (char_length(btrim("community_points_rules"."label")) between 1 and 60),
	CONSTRAINT "community_points_rules_points_check" CHECK ("community_points_rules"."points" between 0 and 1000),
	CONSTRAINT "community_points_rules_cap_check" CHECK ("community_points_rules"."daily_cap" is null or "community_points_rules"."daily_cap" between 1 and 100000)
);
--> statement-breakpoint
CREATE TABLE "community_points_totals" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"portal_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"points" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_points_totals_pkey" PRIMARY KEY("portal_id","contact_id")
);
--> statement-breakpoint
CREATE TABLE "community_team_members" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"portal_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"team_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_team_members_pkey" PRIMARY KEY("portal_id","contact_id")
);
--> statement-breakpoint
CREATE TABLE "community_teams" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"portal_id" uuid NOT NULL,
	"name" text NOT NULL,
	"color" text,
	"icon" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_teams_id_sub_account_key" UNIQUE("id","sub_account_id"),
	CONSTRAINT "community_teams_id_portal_key" UNIQUE("id","portal_id"),
	CONSTRAINT "community_teams_name_check" CHECK (char_length(btrim("community_teams"."name")) between 1 and 60),
	CONSTRAINT "community_teams_color_check" CHECK ("community_teams"."color" is null or "community_teams"."color" ~ '^#[0-9a-f]{6}$'),
	CONSTRAINT "community_teams_icon_check" CHECK ("community_teams"."icon" is null or char_length("community_teams"."icon") between 1 and 40)
);
--> statement-breakpoint
ALTER TABLE "community_events" ADD COLUMN "cover_url" text;--> statement-breakpoint
ALTER TABLE "community_events" ADD COLUMN "join_type" text DEFAULT 'link' NOT NULL;--> statement-breakpoint
ALTER TABLE "community_events" ADD COLUMN "youtube_url" text;--> statement-breakpoint
ALTER TABLE "community_events" ADD COLUMN "rsvp_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "community_events" ADD COLUMN "rsvp_limit" integer;--> statement-breakpoint
ALTER TABLE "community_events" ADD COLUMN "replay_url" text;--> statement-breakpoint
ALTER TABLE "community_events" ADD COLUMN "replay_channel_id" uuid;--> statement-breakpoint
ALTER TABLE "community_events" ADD COLUMN "replay_posted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "community_events" ADD COLUMN "series_label" text;--> statement-breakpoint
ALTER TABLE "community_events" ADD CONSTRAINT "community_events_id_sub_account_key" UNIQUE("id","sub_account_id");--> statement-breakpoint
ALTER TABLE "community_badges" ADD CONSTRAINT "community_badges_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_badges" ADD CONSTRAINT "community_badges_portal_fk" FOREIGN KEY ("portal_id","sub_account_id") REFERENCES "public"."portals"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_challenge_checkins" ADD CONSTRAINT "community_challenge_checkins_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_challenge_checkins" ADD CONSTRAINT "community_challenge_checkins_member_fk" FOREIGN KEY ("challenge_id","contact_id") REFERENCES "public"."community_challenge_members"("challenge_id","contact_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_challenge_checkins" ADD CONSTRAINT "community_challenge_checkins_task_fk" FOREIGN KEY ("task_id","challenge_id") REFERENCES "public"."community_challenge_tasks"("id","challenge_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_challenge_members" ADD CONSTRAINT "community_challenge_members_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_challenge_members" ADD CONSTRAINT "community_challenge_members_challenge_fk" FOREIGN KEY ("challenge_id","sub_account_id") REFERENCES "public"."community_challenges"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_challenge_members" ADD CONSTRAINT "community_challenge_members_contact_fk" FOREIGN KEY ("contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_challenge_tasks" ADD CONSTRAINT "community_challenge_tasks_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_challenge_tasks" ADD CONSTRAINT "community_challenge_tasks_challenge_fk" FOREIGN KEY ("challenge_id","sub_account_id") REFERENCES "public"."community_challenges"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_challenges" ADD CONSTRAINT "community_challenges_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_challenges" ADD CONSTRAINT "community_challenges_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_challenges" ADD CONSTRAINT "community_challenges_portal_fk" FOREIGN KEY ("portal_id","sub_account_id") REFERENCES "public"."portals"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_checkins" ADD CONSTRAINT "community_checkins_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_checkins" ADD CONSTRAINT "community_checkins_portal_fk" FOREIGN KEY ("portal_id","sub_account_id") REFERENCES "public"."portals"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_checkins" ADD CONSTRAINT "community_checkins_contact_fk" FOREIGN KEY ("contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_engagement_settings" ADD CONSTRAINT "community_engagement_settings_replay_channel_id_community_channels_id_fk" FOREIGN KEY ("replay_channel_id") REFERENCES "public"."community_channels"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_engagement_settings" ADD CONSTRAINT "community_engagement_settings_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_engagement_settings" ADD CONSTRAINT "community_engagement_settings_portal_fk" FOREIGN KEY ("portal_id","sub_account_id") REFERENCES "public"."portals"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_event_attendance" ADD CONSTRAINT "community_event_attendance_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_event_attendance" ADD CONSTRAINT "community_event_attendance_event_fk" FOREIGN KEY ("event_id","sub_account_id") REFERENCES "public"."community_events"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_event_attendance" ADD CONSTRAINT "community_event_attendance_contact_fk" FOREIGN KEY ("contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_event_messages" ADD CONSTRAINT "community_event_messages_author_user_id_profiles_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_event_messages" ADD CONSTRAINT "community_event_messages_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_event_messages" ADD CONSTRAINT "community_event_messages_event_fk" FOREIGN KEY ("event_id","sub_account_id") REFERENCES "public"."community_events"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_event_messages" ADD CONSTRAINT "community_event_messages_contact_fk" FOREIGN KEY ("contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_event_rsvps" ADD CONSTRAINT "community_event_rsvps_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_event_rsvps" ADD CONSTRAINT "community_event_rsvps_event_fk" FOREIGN KEY ("event_id","sub_account_id") REFERENCES "public"."community_events"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_event_rsvps" ADD CONSTRAINT "community_event_rsvps_contact_fk" FOREIGN KEY ("contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_funnel_events" ADD CONSTRAINT "community_funnel_events_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_funnel_events" ADD CONSTRAINT "community_funnel_events_portal_fk" FOREIGN KEY ("portal_id","sub_account_id") REFERENCES "public"."portals"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_funnel_events" ADD CONSTRAINT "community_funnel_events_contact_fk" FOREIGN KEY ("contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_leaderboard_prefs" ADD CONSTRAINT "community_leaderboard_prefs_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_leaderboard_prefs" ADD CONSTRAINT "community_leaderboard_prefs_portal_fk" FOREIGN KEY ("portal_id","sub_account_id") REFERENCES "public"."portals"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_leaderboard_prefs" ADD CONSTRAINT "community_leaderboard_prefs_contact_fk" FOREIGN KEY ("contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_levels" ADD CONSTRAINT "community_levels_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_levels" ADD CONSTRAINT "community_levels_portal_fk" FOREIGN KEY ("portal_id","sub_account_id") REFERENCES "public"."portals"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_member_badges" ADD CONSTRAINT "community_member_badges_awarded_by_profiles_id_fk" FOREIGN KEY ("awarded_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_member_badges" ADD CONSTRAINT "community_member_badges_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_member_badges" ADD CONSTRAINT "community_member_badges_badge_fk" FOREIGN KEY ("badge_id","sub_account_id") REFERENCES "public"."community_badges"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_member_badges" ADD CONSTRAINT "community_member_badges_contact_fk" FOREIGN KEY ("contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_member_badges" ADD CONSTRAINT "community_member_badges_portal_fk" FOREIGN KEY ("portal_id","sub_account_id") REFERENCES "public"."portals"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_member_streaks" ADD CONSTRAINT "community_member_streaks_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_member_streaks" ADD CONSTRAINT "community_member_streaks_portal_fk" FOREIGN KEY ("portal_id","sub_account_id") REFERENCES "public"."portals"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_member_streaks" ADD CONSTRAINT "community_member_streaks_contact_fk" FOREIGN KEY ("contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_points_daily" ADD CONSTRAINT "community_points_daily_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_points_daily" ADD CONSTRAINT "community_points_daily_portal_fk" FOREIGN KEY ("portal_id","sub_account_id") REFERENCES "public"."portals"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_points_daily" ADD CONSTRAINT "community_points_daily_contact_fk" FOREIGN KEY ("contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_points_grandfather" ADD CONSTRAINT "community_points_grandfather_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_points_grandfather" ADD CONSTRAINT "community_points_grandfather_portal_fk" FOREIGN KEY ("portal_id","sub_account_id") REFERENCES "public"."portals"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_points_grandfather" ADD CONSTRAINT "community_points_grandfather_contact_fk" FOREIGN KEY ("contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_points_ledger" ADD CONSTRAINT "community_points_ledger_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_points_ledger" ADD CONSTRAINT "community_points_ledger_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_points_ledger" ADD CONSTRAINT "community_points_ledger_portal_fk" FOREIGN KEY ("portal_id","sub_account_id") REFERENCES "public"."portals"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_points_ledger" ADD CONSTRAINT "community_points_ledger_contact_fk" FOREIGN KEY ("contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_points_rules" ADD CONSTRAINT "community_points_rules_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_points_rules" ADD CONSTRAINT "community_points_rules_portal_fk" FOREIGN KEY ("portal_id","sub_account_id") REFERENCES "public"."portals"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_points_totals" ADD CONSTRAINT "community_points_totals_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_points_totals" ADD CONSTRAINT "community_points_totals_portal_fk" FOREIGN KEY ("portal_id","sub_account_id") REFERENCES "public"."portals"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_points_totals" ADD CONSTRAINT "community_points_totals_contact_fk" FOREIGN KEY ("contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_team_members" ADD CONSTRAINT "community_team_members_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_team_members" ADD CONSTRAINT "community_team_members_team_fk" FOREIGN KEY ("team_id","portal_id") REFERENCES "public"."community_teams"("id","portal_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_team_members" ADD CONSTRAINT "community_team_members_contact_fk" FOREIGN KEY ("contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_teams" ADD CONSTRAINT "community_teams_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_teams" ADD CONSTRAINT "community_teams_portal_fk" FOREIGN KEY ("portal_id","sub_account_id") REFERENCES "public"."portals"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "community_badges_portal_idx" ON "community_badges" USING btree ("portal_id","position");--> statement-breakpoint
CREATE INDEX "community_challenge_members_contact_idx" ON "community_challenge_members" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "community_challenge_tasks_challenge_idx" ON "community_challenge_tasks" USING btree ("challenge_id","day","position");--> statement-breakpoint
CREATE INDEX "community_challenges_portal_idx" ON "community_challenges" USING btree ("portal_id","starts_on");--> statement-breakpoint
CREATE INDEX "community_checkins_day_idx" ON "community_checkins" USING btree ("portal_id","day");--> statement-breakpoint
CREATE INDEX "community_event_attendance_occurs_idx" ON "community_event_attendance" USING btree ("event_id","occurs_at");--> statement-breakpoint
CREATE INDEX "community_event_messages_room_idx" ON "community_event_messages" USING btree ("event_id","occurs_at","created_at");--> statement-breakpoint
CREATE INDEX "community_event_rsvps_occurs_idx" ON "community_event_rsvps" USING btree ("event_id","occurs_at");--> statement-breakpoint
CREATE INDEX "community_funnel_events_portal_idx" ON "community_funnel_events" USING btree ("portal_id","created_at");--> statement-breakpoint
CREATE INDEX "community_member_badges_member_idx" ON "community_member_badges" USING btree ("portal_id","contact_id");--> statement-breakpoint
CREATE INDEX "community_points_daily_day_idx" ON "community_points_daily" USING btree ("portal_id","day");--> statement-breakpoint
CREATE INDEX "community_points_ledger_member_idx" ON "community_points_ledger" USING btree ("portal_id","contact_id","created_at");--> statement-breakpoint
CREATE INDEX "community_points_ledger_day_idx" ON "community_points_ledger" USING btree ("portal_id","day");--> statement-breakpoint
CREATE INDEX "community_points_ledger_source_idx" ON "community_points_ledger" USING btree ("source_type","source_id");--> statement-breakpoint
CREATE INDEX "community_points_ledger_contact_idx" ON "community_points_ledger" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "community_points_totals_rank_idx" ON "community_points_totals" USING btree ("portal_id","points");--> statement-breakpoint
CREATE INDEX "community_team_members_team_idx" ON "community_team_members" USING btree ("team_id");--> statement-breakpoint
CREATE INDEX "community_teams_portal_idx" ON "community_teams" USING btree ("portal_id");--> statement-breakpoint
ALTER TABLE "community_events" ADD CONSTRAINT "community_events_replay_channel_id_community_channels_id_fk" FOREIGN KEY ("replay_channel_id") REFERENCES "public"."community_channels"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_events" ADD CONSTRAINT "community_events_cover_check" CHECK ("community_events"."cover_url" is null or ("community_events"."cover_url" ~ '^https://[^[:space:]"<>]+$' and length("community_events"."cover_url") <= 1000));--> statement-breakpoint
ALTER TABLE "community_events" ADD CONSTRAINT "community_events_join_type_check" CHECK ("community_events"."join_type" in ('link', 'youtube_live', 'place'));--> statement-breakpoint
ALTER TABLE "community_events" ADD CONSTRAINT "community_events_youtube_check" CHECK ("community_events"."youtube_url" is null or ("community_events"."youtube_url" ~ '^https://' and length("community_events"."youtube_url") <= 500));--> statement-breakpoint
ALTER TABLE "community_events" ADD CONSTRAINT "community_events_rsvp_limit_check" CHECK ("community_events"."rsvp_limit" is null or "community_events"."rsvp_limit" between 1 and 100000);--> statement-breakpoint
ALTER TABLE "community_events" ADD CONSTRAINT "community_events_replay_check" CHECK ("community_events"."replay_url" is null or ("community_events"."replay_url" ~ '^https://' and length("community_events"."replay_url") <= 500));--> statement-breakpoint
ALTER TABLE "community_events" ADD CONSTRAINT "community_events_series_check" CHECK ("community_events"."series_label" is null or char_length("community_events"."series_label") <= 60);