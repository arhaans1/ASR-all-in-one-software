CREATE TABLE "meta_datasets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"name" text NOT NULL,
	"pixel_id" text NOT NULL,
	"encrypted_token" text,
	"token_hint" text,
	"test_event_code" text,
	"enabled" boolean DEFAULT true NOT NULL,
	"last_test_at" timestamp with time zone,
	"last_test_status" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "meta_datasets_pixel_key" UNIQUE("sub_account_id","pixel_id"),
	CONSTRAINT "meta_datasets_id_sub_account_key" UNIQUE("id","sub_account_id"),
	CONSTRAINT "meta_datasets_pixel_check" CHECK ("meta_datasets"."pixel_id" ~ '^[0-9]{5,20}$'),
	CONSTRAINT "meta_datasets_name_check" CHECK (char_length("meta_datasets"."name") between 1 and 60),
	CONSTRAINT "meta_datasets_test_code_check" CHECK ("meta_datasets"."test_event_code" is null or "meta_datasets"."test_event_code" ~ '^[A-Za-z0-9_-]{1,40}$')
);
--> statement-breakpoint
CREATE TABLE "site_tracking_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"meta_dataset_id" uuid,
	"head_code" text DEFAULT '' NOT NULL,
	"body_code" text DEFAULT '' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "site_tracking_settings_sub_account_key" UNIQUE("sub_account_id"),
	CONSTRAINT "site_tracking_settings_code_check" CHECK (char_length("site_tracking_settings"."head_code") <= 20000 and char_length("site_tracking_settings"."body_code") <= 20000)
);
--> statement-breakpoint
ALTER TABLE "meta_datasets" ADD CONSTRAINT "meta_datasets_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meta_datasets" ADD CONSTRAINT "meta_datasets_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "site_tracking_settings" ADD CONSTRAINT "site_tracking_settings_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;