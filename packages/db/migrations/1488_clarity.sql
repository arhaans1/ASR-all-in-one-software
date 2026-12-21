CREATE TABLE "clarity_api_usage" (
	"token_key" text NOT NULL,
	"day" date NOT NULL,
	"calls" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "clarity_api_usage_pkey" PRIMARY KEY("token_key","day"),
	CONSTRAINT "clarity_api_usage_key_check" CHECK ("clarity_api_usage"."token_key" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "clarity_settings" (
	"sub_account_id" uuid PRIMARY KEY NOT NULL,
	"agency_id" uuid NOT NULL,
	"project_id" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"encrypted_token" text,
	"token_hint" text,
	"token_key" text,
	"synced_at" timestamp with time zone,
	"last_attempt_at" timestamp with time zone,
	"last_manual_at" timestamp with time zone,
	"retry_at" timestamp with time zone,
	"error" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "clarity_settings_project_check" CHECK ("clarity_settings"."project_id" ~ '^[A-Za-z0-9]{6,24}$'),
	CONSTRAINT "clarity_settings_hint_check" CHECK ("clarity_settings"."token_hint" is null or length("clarity_settings"."token_hint") <= 8),
	CONSTRAINT "clarity_settings_token_key_check" CHECK ("clarity_settings"."token_key" is null or "clarity_settings"."token_key" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "clarity_settings_token_check" CHECK (("clarity_settings"."encrypted_token" is null) = ("clarity_settings"."token_key" is null))
);
--> statement-breakpoint
CREATE TABLE "clarity_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"project_id" text NOT NULL,
	"day" date NOT NULL,
	"num_days" integer DEFAULT 1 NOT NULL,
	"metrics" jsonb NOT NULL,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "clarity_snapshots_day_key" UNIQUE("sub_account_id","project_id","day"),
	CONSTRAINT "clarity_snapshots_days_check" CHECK ("clarity_snapshots"."num_days" between 1 and 3),
	CONSTRAINT "clarity_snapshots_metrics_check" CHECK (jsonb_typeof("clarity_snapshots"."metrics") = 'object')
);
--> statement-breakpoint
ALTER TABLE "clarity_settings" ADD CONSTRAINT "clarity_settings_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clarity_settings" ADD CONSTRAINT "clarity_settings_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "clarity_snapshots" ADD CONSTRAINT "clarity_snapshots_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "clarity_settings_agency_idx" ON "clarity_settings" USING btree ("agency_id");--> statement-breakpoint
CREATE INDEX "clarity_snapshots_sub_day_idx" ON "clarity_snapshots" USING btree ("sub_account_id","day");