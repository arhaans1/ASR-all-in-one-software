CREATE TABLE "meta_ad_launches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"ad_account_id" text NOT NULL,
	"name" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"payload" jsonb NOT NULL,
	"step" text DEFAULT 'media' NOT NULL,
	"image_hash" text,
	"video_id" text,
	"campaign_id" text,
	"adset_id" text,
	"creative_id" text,
	"ad_id" text,
	"effective_placements" jsonb,
	"error" text,
	"error_detail" jsonb,
	"locked_until" timestamp with time zone,
	"first_attempt_at" timestamp with time zone,
	"launched_at" timestamp with time zone,
	"activated_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "meta_ad_launches_account_check" CHECK ("meta_ad_launches"."ad_account_id" ~ '^act_[0-9]{5,20}$'),
	CONSTRAINT "meta_ad_launches_status_check" CHECK ("meta_ad_launches"."status" in ('draft', 'launching', 'processing', 'paused', 'active', 'failed')),
	CONSTRAINT "meta_ad_launches_step_check" CHECK ("meta_ad_launches"."step" in ('media', 'campaign', 'adset', 'creative', 'ad', 'done'))
);
--> statement-breakpoint
ALTER TABLE "meta_ad_links" ADD COLUMN "token_source" text;--> statement-breakpoint
ALTER TABLE "meta_ad_links" ADD COLUMN "token_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "meta_ad_links" ADD COLUMN "meta_user_id" text;--> statement-breakpoint
ALTER TABLE "meta_ad_links" ADD COLUMN "page_id" text;--> statement-breakpoint
ALTER TABLE "meta_ad_links" ADD COLUMN "page_name" text;--> statement-breakpoint
ALTER TABLE "meta_ad_links" ADD COLUMN "instagram_user_id" text;--> statement-breakpoint
ALTER TABLE "meta_ad_links" ADD COLUMN "instagram_username" text;--> statement-breakpoint
ALTER TABLE "meta_ad_launches" ADD CONSTRAINT "meta_ad_launches_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meta_ad_launches" ADD CONSTRAINT "meta_ad_launches_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "meta_ad_launches_sub_idx" ON "meta_ad_launches" USING btree ("sub_account_id","created_at");--> statement-breakpoint
CREATE INDEX "meta_ad_links_meta_user_idx" ON "meta_ad_links" USING btree ("meta_user_id");--> statement-breakpoint
ALTER TABLE "meta_ad_links" ADD CONSTRAINT "meta_ad_links_token_source_check" CHECK ("meta_ad_links"."token_source" is null or "meta_ad_links"."token_source" in ('system_user', 'facebook_login'));--> statement-breakpoint
ALTER TABLE "meta_ad_links" ADD CONSTRAINT "meta_ad_links_meta_user_check" CHECK ("meta_ad_links"."meta_user_id" is null or "meta_ad_links"."meta_user_id" ~ '^[0-9]{1,40}$');--> statement-breakpoint
ALTER TABLE "meta_ad_links" ADD CONSTRAINT "meta_ad_links_page_check" CHECK ("meta_ad_links"."page_id" is null or "meta_ad_links"."page_id" ~ '^[0-9]{1,30}$');--> statement-breakpoint
ALTER TABLE "meta_ad_links" ADD CONSTRAINT "meta_ad_links_instagram_check" CHECK ("meta_ad_links"."instagram_user_id" is null or "meta_ad_links"."instagram_user_id" ~ '^[0-9]{1,30}$');