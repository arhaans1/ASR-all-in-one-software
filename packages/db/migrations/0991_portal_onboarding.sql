ALTER TABLE "portal_settings" DROP CONSTRAINT "portal_settings_text_check";--> statement-breakpoint
ALTER TABLE "portal_settings" ADD COLUMN "welcome_popup" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "portal_settings" ADD COLUMN "welcome_title" text;--> statement-breakpoint
ALTER TABLE "portal_settings" ADD COLUMN "welcome_text" text;--> statement-breakpoint
ALTER TABLE "portal_settings" ADD COLUMN "guidelines" text;--> statement-breakpoint
ALTER TABLE "portal_settings" ADD COLUMN "guidelines_updated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "portal_settings" ADD COLUMN "checklist" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "member_profiles" ADD COLUMN "onboarded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "member_profiles" ADD COLUMN "welcomed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "member_profiles" ADD COLUMN "guidelines_accepted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "member_profiles" ADD COLUMN "checklist_closed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "member_profiles" ADD COLUMN "first_live_call_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "portal_settings" ADD CONSTRAINT "portal_settings_text_check" CHECK (coalesce(length("portal_settings"."portal_name"), 0) <= 80 and coalesce(length("portal_settings"."tagline"), 0) <= 160 and coalesce(length("portal_settings"."member_alias"), 0) <= 40 and coalesce(length("portal_settings"."team_alias"), 0) <= 40 and coalesce(length("portal_settings"."welcome_message"), 0) <= 2000 and coalesce(length("portal_settings"."about_text"), 0) <= 4000 and coalesce(length("portal_settings"."welcome_title"), 0) <= 120 and coalesce(length("portal_settings"."welcome_text"), 0) <= 2000 and coalesce(length("portal_settings"."guidelines"), 0) <= 4000);