CREATE TABLE "meta_ad_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"ad_account_id" text NOT NULL,
	"account_name" text,
	"currency" text,
	"source" text DEFAULT 'agency' NOT NULL,
	"result_type" text DEFAULT 'auto' NOT NULL,
	"result_events" text[] DEFAULT '{}'::text[] NOT NULL,
	"campaign_filter" text,
	"page_id" text,
	"page_name" text,
	"instagram_user_id" text,
	"instagram_username" text,
	"position" integer DEFAULT 0 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "meta_ad_accounts_sub_account_key" UNIQUE("sub_account_id","ad_account_id"),
	CONSTRAINT "meta_ad_accounts_account_check" CHECK ("meta_ad_accounts"."ad_account_id" ~ '^act_[0-9]{5,20}$'),
	CONSTRAINT "meta_ad_accounts_source_check" CHECK ("meta_ad_accounts"."source" in ('agency', 'client')),
	CONSTRAINT "meta_ad_accounts_result_type_check" CHECK ("meta_ad_accounts"."result_type" in ('purchase', 'schedule', 'auto')),
	CONSTRAINT "meta_ad_accounts_currency_check" CHECK ("meta_ad_accounts"."currency" is null or "meta_ad_accounts"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "meta_ad_accounts_page_check" CHECK ("meta_ad_accounts"."page_id" is null or "meta_ad_accounts"."page_id" ~ '^[0-9]{1,30}$'),
	CONSTRAINT "meta_ad_accounts_instagram_check" CHECK ("meta_ad_accounts"."instagram_user_id" is null or "meta_ad_accounts"."instagram_user_id" ~ '^[0-9]{1,30}$')
);
--> statement-breakpoint
ALTER TABLE "meta_ad_accounts" ADD CONSTRAINT "meta_ad_accounts_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meta_ad_accounts" ADD CONSTRAINT "meta_ad_accounts_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "meta_ad_accounts_agency_idx" ON "meta_ad_accounts" USING btree ("agency_id");
