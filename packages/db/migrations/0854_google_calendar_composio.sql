ALTER TABLE "user_meeting_connections" DROP CONSTRAINT "user_meeting_connections_provider_check";--> statement-breakpoint
ALTER TABLE "user_meeting_connections" ADD COLUMN "account_email" text;--> statement-breakpoint
ALTER TABLE "user_meeting_connections" ADD CONSTRAINT "user_meeting_connections_provider_check" CHECK ("user_meeting_connections"."provider" in ('zoom', 'google_calendar'));