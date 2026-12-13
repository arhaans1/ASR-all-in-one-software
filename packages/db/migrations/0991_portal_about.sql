CREATE TABLE "portal_about_stats" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"day" date NOT NULL,
	"visits" integer DEFAULT 0 NOT NULL,
	"joins" integer DEFAULT 0 NOT NULL,
	"requests" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "portal_about_stats_sub_account_id_day_pk" PRIMARY KEY("sub_account_id","day"),
	CONSTRAINT "portal_about_stats_counts_check" CHECK ("portal_about_stats"."visits" >= 0 and "portal_about_stats"."joins" >= 0 and "portal_about_stats"."requests" >= 0)
);
--> statement-breakpoint
ALTER TABLE "portal_settings" DROP CONSTRAINT "portal_settings_text_check";--> statement-breakpoint
ALTER TABLE "communities" DROP CONSTRAINT "communities_join_group_check";--> statement-breakpoint
ALTER TABLE "portal_settings" ADD COLUMN "about_page" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "portal_settings" ADD COLUMN "about_text" text;--> statement-breakpoint
ALTER TABLE "portal_about_stats" ADD CONSTRAINT "portal_about_stats_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_settings" ADD CONSTRAINT "portal_settings_text_check" CHECK (coalesce(length("portal_settings"."portal_name"), 0) <= 80 and coalesce(length("portal_settings"."tagline"), 0) <= 160 and coalesce(length("portal_settings"."member_alias"), 0) <= 40 and coalesce(length("portal_settings"."team_alias"), 0) <= 40 and coalesce(length("portal_settings"."welcome_message"), 0) <= 2000 and coalesce(length("portal_settings"."about_text"), 0) <= 4000);--> statement-breakpoint
ALTER TABLE "communities" ADD CONSTRAINT "communities_join_group_check" CHECK ("communities"."join_mode" = 'closed' or "communities"."course_id" is null);