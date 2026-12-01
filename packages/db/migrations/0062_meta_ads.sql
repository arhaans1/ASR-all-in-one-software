CREATE TABLE "meta_ad_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"ad_account_id" text,
	"account_name" text,
	"result_type" text DEFAULT 'auto' NOT NULL,
	"result_events" text[] DEFAULT '{}'::text[] NOT NULL,
	"campaign_filter" text,
	"encrypted_token" text,
	"token_hint" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "meta_ad_links_sub_account_key" UNIQUE("sub_account_id"),
	CONSTRAINT "meta_ad_links_account_check" CHECK ("meta_ad_links"."ad_account_id" ~ '^act_[0-9]{5,20}$'),
	CONSTRAINT "meta_ad_links_result_type_check" CHECK ("meta_ad_links"."result_type" in ('purchase', 'schedule', 'auto'))
);
--> statement-breakpoint
CREATE TABLE "meta_connections" (
	"agency_id" uuid PRIMARY KEY NOT NULL,
	"encrypted_token" text NOT NULL,
	"encrypted_app_secret" text,
	"token_hint" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "meta_ad_links" ADD CONSTRAINT "meta_ad_links_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meta_ad_links" ADD CONSTRAINT "meta_ad_links_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meta_connections" ADD CONSTRAINT "meta_connections_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meta_connections" ADD CONSTRAINT "meta_connections_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;