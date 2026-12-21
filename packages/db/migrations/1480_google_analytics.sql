CREATE TABLE "ga_connections" (
	"agency_id" uuid PRIMARY KEY NOT NULL,
	"encrypted_refresh_token" text NOT NULL,
	"google_email" text,
	"google_user_id" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ga_daily_metrics" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"property_id" text NOT NULL,
	"date" date NOT NULL,
	"kind" text NOT NULL,
	"dim1" text DEFAULT '' NOT NULL,
	"dim2" text DEFAULT '' NOT NULL,
	"dim3" text DEFAULT '' NOT NULL,
	"sessions" bigint DEFAULT 0 NOT NULL,
	"total_users" bigint DEFAULT 0 NOT NULL,
	"new_users" bigint DEFAULT 0 NOT NULL,
	"active_users" bigint DEFAULT 0 NOT NULL,
	"engaged_sessions" bigint DEFAULT 0 NOT NULL,
	"engagement_seconds" numeric(18, 2) DEFAULT '0' NOT NULL,
	"key_events" numeric(18, 2) DEFAULT '0' NOT NULL,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ga_daily_metrics_row_key" UNIQUE("sub_account_id","property_id","date","kind","dim1","dim2","dim3"),
	CONSTRAINT "ga_daily_metrics_kind_check" CHECK ("ga_daily_metrics"."kind" in ('total', 'location', 'source', 'landing', 'device')),
	CONSTRAINT "ga_daily_metrics_property_check" CHECK ("ga_daily_metrics"."property_id" ~ '^[0-9]{1,20}$')
);
--> statement-breakpoint
CREATE TABLE "ga_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"source" text DEFAULT 'agency' NOT NULL,
	"encrypted_refresh_token" text,
	"google_email" text,
	"property_id" text,
	"property_name" text,
	"account_name" text,
	"time_zone" text,
	"currency" text,
	"measurement_id" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ga_links_sub_account_key" UNIQUE("sub_account_id"),
	CONSTRAINT "ga_links_source_check" CHECK ("ga_links"."source" in ('agency', 'client')),
	CONSTRAINT "ga_links_property_check" CHECK ("ga_links"."property_id" is null or "ga_links"."property_id" ~ '^[0-9]{1,20}$'),
	CONSTRAINT "ga_links_measurement_check" CHECK ("ga_links"."measurement_id" is null or "ga_links"."measurement_id" ~ '^G-[A-Z0-9]{4,20}$'),
	CONSTRAINT "ga_links_currency_check" CHECK ("ga_links"."currency" is null or "ga_links"."currency" ~ '^[A-Z]{3}$'),
	CONSTRAINT "ga_links_client_token_check" CHECK ("ga_links"."source" = 'client' or "ga_links"."encrypted_refresh_token" is null)
);
--> statement-breakpoint
CREATE TABLE "ga_sync" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"property_id" text NOT NULL,
	"synced_at" timestamp with time zone,
	"backfilled_from" date,
	"backfill_done_at" timestamp with time zone,
	"retry_at" timestamp with time zone,
	"error" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ga_sync_pkey" PRIMARY KEY("sub_account_id"),
	CONSTRAINT "ga_sync_property_check" CHECK ("ga_sync"."property_id" ~ '^[0-9]{1,20}$')
);
--> statement-breakpoint
ALTER TABLE "site_tracking_settings" ADD COLUMN "ga4_measurement_id" text;--> statement-breakpoint
ALTER TABLE "ga_connections" ADD CONSTRAINT "ga_connections_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ga_connections" ADD CONSTRAINT "ga_connections_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ga_daily_metrics" ADD CONSTRAINT "ga_daily_metrics_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ga_links" ADD CONSTRAINT "ga_links_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ga_links" ADD CONSTRAINT "ga_links_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ga_sync" ADD CONSTRAINT "ga_sync_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ga_daily_metrics_sub_kind_date_idx" ON "ga_daily_metrics" USING btree ("sub_account_id","kind","date");--> statement-breakpoint
CREATE INDEX "ga_links_agency_idx" ON "ga_links" USING btree ("agency_id");--> statement-breakpoint
CREATE INDEX "ga_sync_due_idx" ON "ga_sync" USING btree ("synced_at");--> statement-breakpoint
ALTER TABLE "site_tracking_settings" ADD CONSTRAINT "site_tracking_settings_ga4_check" CHECK ("site_tracking_settings"."ga4_measurement_id" is null or "site_tracking_settings"."ga4_measurement_id" ~ '^G-[A-Z0-9]{4,20}$');