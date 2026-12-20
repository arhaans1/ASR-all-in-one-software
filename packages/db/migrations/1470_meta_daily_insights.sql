CREATE TABLE "meta_daily_insights" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"ad_account_id" text NOT NULL,
	"date" date NOT NULL,
	"campaign_id" text,
	"campaign_name" text,
	"adset_id" text,
	"adset_name" text,
	"ad_id" text NOT NULL,
	"ad_name" text,
	"currency" text,
	"status" text,
	"spend" numeric(16, 4) DEFAULT '0' NOT NULL,
	"impressions" bigint DEFAULT 0 NOT NULL,
	"reach" bigint DEFAULT 0 NOT NULL,
	"frequency" numeric(16, 4),
	"clicks" bigint DEFAULT 0 NOT NULL,
	"inline_link_clicks" bigint DEFAULT 0 NOT NULL,
	"outbound_clicks" bigint DEFAULT 0 NOT NULL,
	"unique_outbound_clicks" bigint DEFAULT 0 NOT NULL,
	"unique_outbound_clicks_ctr" numeric(16, 4),
	"cpm" numeric(16, 4),
	"cpc" numeric(16, 4),
	"ctr" numeric(16, 4),
	"actions_json" jsonb,
	"action_values_json" jsonb,
	"conversions_json" jsonb,
	"conversion_values_json" jsonb,
	"video_3s_plays" bigint DEFAULT 0 NOT NULL,
	"video_p25_watched" bigint DEFAULT 0 NOT NULL,
	"video_p50_watched" bigint DEFAULT 0 NOT NULL,
	"video_p75_watched" bigint DEFAULT 0 NOT NULL,
	"video_p100_watched" bigint DEFAULT 0 NOT NULL,
	"video_thruplay" bigint DEFAULT 0 NOT NULL,
	"add_to_cart" bigint DEFAULT 0 NOT NULL,
	"meta_leads" bigint DEFAULT 0 NOT NULL,
	"meta_purchases" bigint DEFAULT 0 NOT NULL,
	"meta_purchase_value" numeric(16, 4) DEFAULT '0' NOT NULL,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "meta_daily_insights_ad_day_key" UNIQUE("sub_account_id","ad_account_id","date","ad_id"),
	CONSTRAINT "meta_daily_insights_account_check" CHECK ("meta_daily_insights"."ad_account_id" ~ '^act_[0-9]{5,20}$'),
	CONSTRAINT "meta_daily_insights_currency_check" CHECK ("meta_daily_insights"."currency" is null or "meta_daily_insights"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "meta_daily_insights_spend_check" CHECK ("meta_daily_insights"."spend" >= 0)
);
--> statement-breakpoint
CREATE TABLE "meta_insights_sync" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"ad_account_id" text NOT NULL,
	"synced_at" timestamp with time zone,
	"backfilled_from" date,
	"backfill_done_at" timestamp with time zone,
	"retry_at" timestamp with time zone,
	"error" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "meta_insights_sync_pkey" PRIMARY KEY("sub_account_id","ad_account_id"),
	CONSTRAINT "meta_insights_sync_account_check" CHECK ("meta_insights_sync"."ad_account_id" ~ '^act_[0-9]{5,20}$')
);
--> statement-breakpoint
ALTER TABLE "meta_daily_insights" ADD CONSTRAINT "meta_daily_insights_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meta_insights_sync" ADD CONSTRAINT "meta_insights_sync_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "meta_daily_insights_sub_date_idx" ON "meta_daily_insights" USING btree ("sub_account_id","date");--> statement-breakpoint
CREATE INDEX "meta_daily_insights_agency_date_idx" ON "meta_daily_insights" USING btree ("agency_id","date");--> statement-breakpoint
CREATE INDEX "meta_daily_insights_campaign_idx" ON "meta_daily_insights" USING btree ("sub_account_id","campaign_id","date");--> statement-breakpoint
CREATE INDEX "meta_insights_sync_due_idx" ON "meta_insights_sync" USING btree ("synced_at");