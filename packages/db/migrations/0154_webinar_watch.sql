CREATE TABLE "webinar_watch_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"webinar_id" uuid NOT NULL,
	"registration_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"watched_seconds" integer DEFAULT 0 NOT NULL,
	"max_position_seconds" integer DEFAULT 0 NOT NULL,
	"skips" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "webinar_watch_sessions_client_key" UNIQUE("registration_id","client_id"),
	CONSTRAINT "webinar_watch_sessions_numbers_check" CHECK ("webinar_watch_sessions"."watched_seconds" >= 0 and "webinar_watch_sessions"."max_position_seconds" >= 0 and "webinar_watch_sessions"."skips" >= 0)
);
--> statement-breakpoint
ALTER TABLE "webinar_registrations" ADD COLUMN "reached_pitch_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "webinar_registrations" ADD COLUMN "left_early_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "webinar_registrations" ADD COLUMN "fields_synced_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "webinars" ADD COLUMN "pitch_at_seconds" integer;--> statement-breakpoint
ALTER TABLE "webinar_watch_sessions" ADD CONSTRAINT "webinar_watch_sessions_registration_id_webinar_registrations_id_fk" FOREIGN KEY ("registration_id") REFERENCES "public"."webinar_registrations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webinar_watch_sessions" ADD CONSTRAINT "webinar_watch_sessions_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webinar_watch_sessions" ADD CONSTRAINT "webinar_watch_sessions_webinar_fk" FOREIGN KEY ("webinar_id","sub_account_id") REFERENCES "public"."webinars"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "webinar_watch_sessions_webinar_idx" ON "webinar_watch_sessions" USING btree ("webinar_id");--> statement-breakpoint
ALTER TABLE "webinars" ADD CONSTRAINT "webinars_pitch_check" CHECK ("webinars"."pitch_at_seconds" is null or "webinars"."pitch_at_seconds" between 0 and 36000);