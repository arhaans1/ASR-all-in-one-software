CREATE TABLE "webinar_registrations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"webinar_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"session_at" timestamp with time zone NOT NULL,
	"registered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reminders_sent" text[] DEFAULT '{}'::text[] NOT NULL,
	"attended_at" timestamp with time zone,
	"last_seen_at" timestamp with time zone,
	"offer_clicked_at" timestamp with time zone,
	"origin" text,
	CONSTRAINT "webinar_registrations_session_key" UNIQUE("webinar_id","contact_id","session_at")
);
--> statement-breakpoint
CREATE TABLE "webinars" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"kind" text DEFAULT 'evergreen' NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"video_url" text,
	"duration_minutes" integer DEFAULT 60 NOT NULL,
	"timezone" text DEFAULT 'Asia/Kolkata' NOT NULL,
	"starts_at" timestamp with time zone,
	"daily_times" text[] DEFAULT '{}'::text[] NOT NULL,
	"offer" jsonb,
	"replay_hours" integer DEFAULT 24 NOT NULL,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "webinars_id_sub_account_key" UNIQUE("id","sub_account_id"),
	CONSTRAINT "webinars_kind_check" CHECK ("webinars"."kind" in ('live', 'evergreen')),
	CONSTRAINT "webinars_status_check" CHECK ("webinars"."status" in ('draft', 'published')),
	CONSTRAINT "webinars_numbers_check" CHECK ("webinars"."duration_minutes" between 5 and 600 and "webinars"."replay_hours" between 0 and 720)
);
--> statement-breakpoint
ALTER TABLE "webinar_registrations" ADD CONSTRAINT "webinar_registrations_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webinar_registrations" ADD CONSTRAINT "webinar_registrations_webinar_fk" FOREIGN KEY ("webinar_id","sub_account_id") REFERENCES "public"."webinars"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webinars" ADD CONSTRAINT "webinars_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webinars" ADD CONSTRAINT "webinars_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "webinar_registrations_session_idx" ON "webinar_registrations" USING btree ("session_at");