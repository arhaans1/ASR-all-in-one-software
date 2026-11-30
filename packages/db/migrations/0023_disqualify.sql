ALTER TABLE "form_submissions" ADD COLUMN "disqualified" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "calendars" ADD COLUMN "blocked_tags" text[] DEFAULT '{}'::text[] NOT NULL;