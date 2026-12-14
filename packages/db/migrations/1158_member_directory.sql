ALTER TABLE "member_profiles" ADD COLUMN "location" text;--> statement-breakpoint
ALTER TABLE "member_profiles" ADD COLUMN "last_active_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "member_profiles" ADD CONSTRAINT "member_profiles_location_check" CHECK (length("member_profiles"."location") <= 80);