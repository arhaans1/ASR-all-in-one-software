CREATE TABLE "user_meeting_connections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"external_account_id" text NOT NULL,
	"external_user_id" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_meeting_connections_user_provider_key" UNIQUE("user_id","provider"),
	CONSTRAINT "user_meeting_connections_provider_check" CHECK ("user_meeting_connections"."provider" in ('zoom')),
	CONSTRAINT "user_meeting_connections_status_check" CHECK ("user_meeting_connections"."status" in ('pending', 'active'))
);
--> statement-breakpoint
ALTER TABLE "calendars" DROP CONSTRAINT "calendars_meeting_link_check";--> statement-breakpoint
ALTER TABLE "appointments" ADD COLUMN "meeting_provider" text;--> statement-breakpoint
ALTER TABLE "appointments" ADD COLUMN "meeting_external_id" text;--> statement-breakpoint
ALTER TABLE "appointments" ADD COLUMN "meeting_host_user_id" uuid;--> statement-breakpoint
ALTER TABLE "user_meeting_connections" ADD CONSTRAINT "user_meeting_connections_user_id_profiles_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_meeting_host_user_id_profiles_id_fk" FOREIGN KEY ("meeting_host_user_id") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendars" ADD CONSTRAINT "calendars_meeting_link_check" CHECK ("calendars"."meeting_link" in ('none', 'google_meet', 'zoom'));