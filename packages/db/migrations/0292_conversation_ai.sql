CREATE TABLE "conversation_ai" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"channels" text[] DEFAULT '{chat}'::text[] NOT NULL,
	"name" text DEFAULT '' NOT NULL,
	"instructions" text DEFAULT '' NOT NULL,
	"knowledge" text DEFAULT '' NOT NULL,
	"handoff_message" text DEFAULT '' NOT NULL,
	"max_replies" integer DEFAULT 10 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "conversation_ai_sub_account_key" UNIQUE("sub_account_id"),
	CONSTRAINT "conversation_ai_channels_check" CHECK ("conversation_ai"."channels" <@ array['chat', 'whatsapp', 'whatsapp_qr']::text[]),
	CONSTRAINT "conversation_ai_lengths_check" CHECK (length("conversation_ai"."name") <= 60 and length("conversation_ai"."instructions") <= 4000 and length("conversation_ai"."knowledge") <= 20000 and length("conversation_ai"."handoff_message") <= 500),
	CONSTRAINT "conversation_ai_max_replies_check" CHECK ("conversation_ai"."max_replies" between 1 and 50)
);
--> statement-breakpoint
ALTER TABLE "messages" DROP CONSTRAINT "messages_origin_check";--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "ai_status" text;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "ai_replies" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "conversations" ADD COLUMN "ai_pending_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "conversation_ai" ADD CONSTRAINT "conversation_ai_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_ai" ADD CONSTRAINT "conversation_ai_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_ai_status_check" CHECK ("conversations"."ai_status" is null or "conversations"."ai_status" in ('active', 'handed_off', 'off'));--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_origin_check" CHECK ("messages"."origin" is null or "messages"."origin" in ('mailbox', 'ai'));