CREATE TABLE "google_ads_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"customer_id" text NOT NULL,
	"account_name" text,
	"currency" text,
	"time_zone" text,
	"source" text DEFAULT 'agency' NOT NULL,
	"login_customer_id" text,
	"position" integer DEFAULT 0 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "google_ads_accounts_sub_account_key" UNIQUE("sub_account_id","customer_id"),
	CONSTRAINT "google_ads_accounts_customer_check" CHECK ("google_ads_accounts"."customer_id" ~ '^[0-9]{10}$'),
	CONSTRAINT "google_ads_accounts_login_customer_check" CHECK ("google_ads_accounts"."login_customer_id" is null or "google_ads_accounts"."login_customer_id" ~ '^[0-9]{10}$'),
	CONSTRAINT "google_ads_accounts_source_check" CHECK ("google_ads_accounts"."source" in ('agency', 'client')),
	CONSTRAINT "google_ads_accounts_currency_check" CHECK ("google_ads_accounts"."currency" is null or "google_ads_accounts"."currency" ~ '^[A-Z]{3}$')
);
--> statement-breakpoint
CREATE TABLE "google_ads_connections" (
	"agency_id" uuid PRIMARY KEY NOT NULL,
	"encrypted_refresh_token" text NOT NULL,
	"token_hint" text NOT NULL,
	"google_email" text,
	"login_customer_id" text,
	"manager_name" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "google_ads_connections_login_customer_check" CHECK ("google_ads_connections"."login_customer_id" is null or "google_ads_connections"."login_customer_id" ~ '^[0-9]{10}$'),
	CONSTRAINT "google_ads_connections_email_check" CHECK ("google_ads_connections"."google_email" is null or length("google_ads_connections"."google_email") <= 320)
);
--> statement-breakpoint
CREATE TABLE "google_ads_daily_insights" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"customer_id" text NOT NULL,
	"date" date NOT NULL,
	"level" text DEFAULT 'ad' NOT NULL,
	"campaign_id" text NOT NULL,
	"campaign_name" text,
	"channel_type" text,
	"channel_sub_type" text,
	"campaign_status" text,
	"ad_group_id" text DEFAULT '' NOT NULL,
	"ad_group_name" text,
	"ad_group_status" text,
	"ad_id" text DEFAULT '' NOT NULL,
	"ad_name" text,
	"ad_type" text,
	"ad_status" text,
	"currency" text,
	"cost" numeric(16, 4) DEFAULT '0' NOT NULL,
	"impressions" bigint DEFAULT 0 NOT NULL,
	"clicks" bigint DEFAULT 0 NOT NULL,
	"interactions" bigint DEFAULT 0 NOT NULL,
	"conversions" numeric(16, 4) DEFAULT '0' NOT NULL,
	"conversions_value" numeric(16, 4) DEFAULT '0' NOT NULL,
	"all_conversions" numeric(16, 4) DEFAULT '0' NOT NULL,
	"view_through_conversions" bigint DEFAULT 0 NOT NULL,
	"video_trueview_views" bigint DEFAULT 0 NOT NULL,
	"video_trueview_view_rate" numeric(12, 8),
	"trueview_average_cpv" numeric(16, 4),
	"video_quartile_p25_rate" numeric(12, 8),
	"video_quartile_p50_rate" numeric(12, 8),
	"video_quartile_p75_rate" numeric(12, 8),
	"video_quartile_p100_rate" numeric(12, 8),
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "google_ads_daily_insights_row_key" UNIQUE("sub_account_id","customer_id","date","campaign_id","ad_group_id","ad_id"),
	CONSTRAINT "google_ads_daily_insights_customer_check" CHECK ("google_ads_daily_insights"."customer_id" ~ '^[0-9]{10}$'),
	CONSTRAINT "google_ads_daily_insights_level_check" CHECK ("google_ads_daily_insights"."level" in ('ad', 'campaign')),
	CONSTRAINT "google_ads_daily_insights_currency_check" CHECK ("google_ads_daily_insights"."currency" is null or "google_ads_daily_insights"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "google_ads_daily_insights_cost_check" CHECK ("google_ads_daily_insights"."cost" >= 0)
);
--> statement-breakpoint
CREATE TABLE "google_ads_insights_sync" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"customer_id" text NOT NULL,
	"synced_at" timestamp with time zone,
	"backfilled_from" date,
	"backfill_done_at" timestamp with time zone,
	"retry_at" timestamp with time zone,
	"error" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "google_ads_insights_sync_pkey" PRIMARY KEY("sub_account_id","customer_id"),
	CONSTRAINT "google_ads_insights_sync_customer_check" CHECK ("google_ads_insights_sync"."customer_id" ~ '^[0-9]{10}$')
);
--> statement-breakpoint
CREATE TABLE "google_ads_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"encrypted_refresh_token" text,
	"token_hint" text,
	"google_email" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "google_ads_links_sub_account_key" UNIQUE("sub_account_id"),
	CONSTRAINT "google_ads_links_email_check" CHECK ("google_ads_links"."google_email" is null or length("google_ads_links"."google_email") <= 320)
);
--> statement-breakpoint
ALTER TABLE "google_ads_accounts" ADD CONSTRAINT "google_ads_accounts_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "google_ads_accounts" ADD CONSTRAINT "google_ads_accounts_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "google_ads_connections" ADD CONSTRAINT "google_ads_connections_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "google_ads_connections" ADD CONSTRAINT "google_ads_connections_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "google_ads_daily_insights" ADD CONSTRAINT "google_ads_daily_insights_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "google_ads_insights_sync" ADD CONSTRAINT "google_ads_insights_sync_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "google_ads_links" ADD CONSTRAINT "google_ads_links_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "google_ads_links" ADD CONSTRAINT "google_ads_links_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "google_ads_accounts_agency_idx" ON "google_ads_accounts" USING btree ("agency_id");--> statement-breakpoint
CREATE INDEX "google_ads_daily_insights_sub_date_idx" ON "google_ads_daily_insights" USING btree ("sub_account_id","date");--> statement-breakpoint
CREATE INDEX "google_ads_daily_insights_agency_date_idx" ON "google_ads_daily_insights" USING btree ("agency_id","date");--> statement-breakpoint
CREATE INDEX "google_ads_daily_insights_campaign_idx" ON "google_ads_daily_insights" USING btree ("sub_account_id","campaign_id","date");--> statement-breakpoint
CREATE INDEX "google_ads_insights_sync_due_idx" ON "google_ads_insights_sync" USING btree ("synced_at");--> statement-breakpoint
CREATE INDEX "google_ads_links_agency_idx" ON "google_ads_links" USING btree ("agency_id");