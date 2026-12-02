CREATE TABLE "user_calendar_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"account_email" text NOT NULL,
	"encrypted_refresh_token" text NOT NULL,
	"encrypted_access_token" text,
	"access_expires_at" timestamp with time zone,
	"last_error" text,
	"last_synced_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_calendar_connections_user_key" UNIQUE("user_id"),
	CONSTRAINT "user_calendar_connections_provider_check" CHECK ("user_calendar_connections"."provider" in ('google', 'microsoft'))
);
--> statement-breakpoint
ALTER TABLE "appointments" ADD COLUMN "meeting_url" text;--> statement-breakpoint
ALTER TABLE "appointments" ADD COLUMN "external_owner_user_id" uuid;--> statement-breakpoint
ALTER TABLE "calendars" ADD COLUMN "meeting_link" text DEFAULT 'none' NOT NULL;--> statement-breakpoint
ALTER TABLE "user_calendar_connections" ADD CONSTRAINT "user_calendar_connections_user_id_profiles_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_external_owner_user_id_profiles_id_fk" FOREIGN KEY ("external_owner_user_id") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendars" ADD CONSTRAINT "calendars_meeting_link_check" CHECK ("calendars"."meeting_link" in ('none', 'google_meet'));