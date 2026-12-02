CREATE TABLE "agency_ai_keys" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"encrypted_key" text NOT NULL,
	"key_hint" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agency_ai_keys_provider_key" UNIQUE("agency_id","provider"),
	CONSTRAINT "agency_ai_keys_provider_check" CHECK ("agency_ai_keys"."provider" in ('anthropic', 'openai', 'xai', 'openrouter'))
);
--> statement-breakpoint
CREATE TABLE "agency_ai_routing" (
	"agency_id" uuid NOT NULL,
	"job_type" text NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agency_ai_routing_agency_id_job_type_pk" PRIMARY KEY("agency_id","job_type"),
	CONSTRAINT "agency_ai_routing_job_check" CHECK ("agency_ai_routing"."job_type" in ('copy', 'page_build', 'image', 'vision_qa')),
	CONSTRAINT "agency_ai_routing_provider_check" CHECK ("agency_ai_routing"."provider" in ('anthropic', 'openai', 'xai', 'openrouter'))
);
--> statement-breakpoint
CREATE TABLE "ai_budgets" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid PRIMARY KEY NOT NULL,
	"monthly_cap_usd" numeric(12, 2),
	"warned_month" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_budgets_cap_check" CHECK ("ai_budgets"."monthly_cap_usd" is null or "ai_budgets"."monthly_cap_usd" >= 0)
);
--> statement-breakpoint
CREATE TABLE "ai_price_book" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"input_per_mtok" numeric(12, 6) DEFAULT '0' NOT NULL,
	"output_per_mtok" numeric(12, 6) DEFAULT '0' NOT NULL,
	"cache_read_per_mtok" numeric(12, 6) DEFAULT '0' NOT NULL,
	"cache_write_per_mtok" numeric(12, 6) DEFAULT '0' NOT NULL,
	"per_image" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"batch_multiplier" numeric(6, 4) DEFAULT '1' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_price_book_version_key" UNIQUE NULLS NOT DISTINCT("agency_id","provider","model","version")
);
--> statement-breakpoint
CREATE TABLE "ai_usage_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"job_id" uuid,
	"project_id" uuid,
	"user_id" uuid,
	"job_type" text NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"cache_read_tokens" integer DEFAULT 0 NOT NULL,
	"cache_write_tokens" integer DEFAULT 0 NOT NULL,
	"image_count" integer DEFAULT 0 NOT NULL,
	"quality" text,
	"batch" integer DEFAULT 0 NOT NULL,
	"cost_usd" numeric(12, 6) NOT NULL,
	"price_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "agency_ai_keys" ADD CONSTRAINT "agency_ai_keys_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_ai_keys" ADD CONSTRAINT "agency_ai_keys_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_ai_routing" ADD CONSTRAINT "agency_ai_routing_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_budgets" ADD CONSTRAINT "ai_budgets_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_price_book" ADD CONSTRAINT "ai_price_book_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_price_book" ADD CONSTRAINT "ai_price_book_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_usage_events" ADD CONSTRAINT "ai_usage_events_user_id_profiles_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_usage_events" ADD CONSTRAINT "ai_usage_events_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_price_book_model_idx" ON "ai_price_book" USING btree ("provider","model");--> statement-breakpoint
CREATE INDEX "ai_usage_events_sub_account_idx" ON "ai_usage_events" USING btree ("sub_account_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "ai_usage_events_agency_idx" ON "ai_usage_events" USING btree ("agency_id","created_at" DESC NULLS LAST);