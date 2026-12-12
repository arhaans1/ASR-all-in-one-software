ALTER TABLE "support_threads" ADD COLUMN "desk" text DEFAULT 'asr' NOT NULL;--> statement-breakpoint
ALTER TABLE "support_threads" ADD CONSTRAINT "support_threads_desk_check" CHECK ("support_threads"."desk" in ('asr', 'agency'));--> statement-breakpoint
CREATE INDEX "support_threads_desk_idx" ON "support_threads" USING btree ("agency_id","desk","updated_at" DESC NULLS LAST);--> statement-breakpoint
ALTER TABLE "support_messages" ADD COLUMN "agency_emailed_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "support_messages_agency_email_idx" ON "support_messages" USING btree ("created_at") WHERE "support_messages"."agency_emailed_at" is null and "support_messages"."author_kind" = 'customer';--> statement-breakpoint
ALTER TABLE "agency_support_settings" ADD COLUMN "support_email" text;--> statement-breakpoint
ALTER TABLE "agency_support_settings" ADD COLUMN "client_chat" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "agency_support_settings" DROP CONSTRAINT "agency_support_settings_client_check";--> statement-breakpoint
ALTER TABLE "agency_support_settings" ADD CONSTRAINT "agency_support_settings_client_check" CHECK ("agency_support_settings"."client_support" in ('asr', 'agency', 'off'));--> statement-breakpoint
ALTER TABLE "agency_support_settings" ALTER COLUMN "client_support" SET DEFAULT 'agency';--> statement-breakpoint
ALTER TABLE "agency_support_settings" ADD CONSTRAINT "agency_support_settings_email_check" CHECK ("agency_support_settings"."support_email" is null or (char_length("agency_support_settings"."support_email") <= 254 and "agency_support_settings"."support_email" ~ '^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$'));--> statement-breakpoint
CREATE TABLE "platform_support_ai" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"one_row" boolean DEFAULT true NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"encrypted_key" text NOT NULL,
	"key_hint" text NOT NULL,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "platform_support_ai_one_row_key" UNIQUE("one_row"),
	CONSTRAINT "platform_support_ai_one_row" CHECK ("platform_support_ai"."one_row"),
	CONSTRAINT "platform_support_ai_provider_check" CHECK ("platform_support_ai"."provider" in ('anthropic', 'openai', 'xai', 'openrouter')),
	CONSTRAINT "platform_support_ai_model_check" CHECK (char_length("platform_support_ai"."model") between 2 and 100)
);
--> statement-breakpoint
ALTER TABLE "platform_support_ai" ADD CONSTRAINT "platform_support_ai_updated_by_profiles_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;
--> statement-breakpoint
CREATE TABLE "support_client_chat_off" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "support_client_chat_off_sub_account_key" UNIQUE("sub_account_id")
);
--> statement-breakpoint
ALTER TABLE "support_client_chat_off" ADD CONSTRAINT "support_client_chat_off_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_client_chat_off" ADD CONSTRAINT "support_client_chat_off_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_client_chat_off" ADD CONSTRAINT "support_client_chat_off_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "support_client_chat_off_agency_idx" ON "support_client_chat_off" USING btree ("agency_id");
