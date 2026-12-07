ALTER TABLE "subscriptions" ADD COLUMN "paused_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "pause_action" text;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "pause_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "pause_requested_by" uuid;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "pause_sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_pause_requested_by_profiles_id_fk" FOREIGN KEY ("pause_requested_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;