CREATE TABLE "webinar_poll_votes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"webinar_id" uuid NOT NULL,
	"registration_id" uuid NOT NULL,
	"poll_id" text NOT NULL,
	"choice" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "webinar_poll_votes_once" UNIQUE("registration_id","poll_id")
);
--> statement-breakpoint
CREATE TABLE "webinar_questions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"webinar_id" uuid NOT NULL,
	"registration_id" uuid NOT NULL,
	"session_at" timestamp with time zone NOT NULL,
	"at_second" integer DEFAULT 0 NOT NULL,
	"body" text NOT NULL,
	"answer" text,
	"answered_at" timestamp with time zone,
	"answered_by" uuid,
	"hidden" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "webinar_registrations" ADD COLUMN "watch_seconds" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "webinar_registrations" ADD COLUMN "max_offset_seconds" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "webinar_registrations" ADD COLUMN "viewer_timezone" text;--> statement-breakpoint
ALTER TABLE "webinar_registrations" ADD COLUMN "handout_clicked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "webinar_registrations" ADD COLUMN "replay_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "webinars" ADD COLUMN "schedule" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "webinars" ADD COLUMN "room" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "webinars" ADD COLUMN "interactions" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "webinars" ADD COLUMN "password_hash" text;--> statement-breakpoint
ALTER TABLE "webinar_poll_votes" ADD CONSTRAINT "webinar_poll_votes_registration_id_webinar_registrations_id_fk" FOREIGN KEY ("registration_id") REFERENCES "public"."webinar_registrations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webinar_poll_votes" ADD CONSTRAINT "webinar_poll_votes_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webinar_poll_votes" ADD CONSTRAINT "webinar_poll_votes_webinar_fk" FOREIGN KEY ("webinar_id","sub_account_id") REFERENCES "public"."webinars"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webinar_questions" ADD CONSTRAINT "webinar_questions_registration_id_webinar_registrations_id_fk" FOREIGN KEY ("registration_id") REFERENCES "public"."webinar_registrations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webinar_questions" ADD CONSTRAINT "webinar_questions_answered_by_profiles_id_fk" FOREIGN KEY ("answered_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webinar_questions" ADD CONSTRAINT "webinar_questions_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "webinar_questions" ADD CONSTRAINT "webinar_questions_webinar_fk" FOREIGN KEY ("webinar_id","sub_account_id") REFERENCES "public"."webinars"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "webinar_poll_votes_poll_idx" ON "webinar_poll_votes" USING btree ("webinar_id","poll_id");--> statement-breakpoint
CREATE INDEX "webinar_questions_webinar_idx" ON "webinar_questions" USING btree ("webinar_id","created_at");