ALTER TABLE "calendars" ADD COLUMN "assign_lead" text DEFAULT 'if_unowned' NOT NULL;--> statement-breakpoint
ALTER TABLE "calendars" ADD COLUMN "lead_pipeline_id" uuid;--> statement-breakpoint
ALTER TABLE "calendars" ADD CONSTRAINT "calendars_assign_lead_check" CHECK ("calendars"."assign_lead" in ('always', 'if_unowned', 'off'));