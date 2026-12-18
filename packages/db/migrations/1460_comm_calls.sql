CREATE TABLE "comm_call_settings" (
	"agency_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"days" text[] DEFAULT '{mon,tue,wed,thu,fri}'::text[] NOT NULL,
	"from_time" text DEFAULT '10:00' NOT NULL,
	"to_time" text DEFAULT '19:00' NOT NULL,
	"timezone" text DEFAULT 'Asia/Kolkata' NOT NULL,
	"status" text DEFAULT 'online' NOT NULL,
	"status_changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "comm_call_settings_agency_id_user_id_pk" PRIMARY KEY("agency_id","user_id"),
	CONSTRAINT "comm_call_settings_status_check" CHECK ("comm_call_settings"."status" in ('online', 'busy', 'offline')),
	CONSTRAINT "comm_call_settings_days_check" CHECK ("comm_call_settings"."days" <@ array['mon','tue','wed','thu','fri','sat','sun']::text[] and cardinality("comm_call_settings"."days") between 1 and 7),
	CONSTRAINT "comm_call_settings_time_check" CHECK ("comm_call_settings"."from_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' and "comm_call_settings"."to_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' and "comm_call_settings"."from_time" < "comm_call_settings"."to_time"),
	CONSTRAINT "comm_call_settings_timezone_check" CHECK (length("comm_call_settings"."timezone") between 1 and 64)
);
--> statement-breakpoint
CREATE TABLE "comm_call_signals" (
	"call_id" uuid PRIMARY KEY NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"offer_sdp" text NOT NULL,
	"answer_sdp" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "comm_call_signals_size_check" CHECK (length("comm_call_signals"."offer_sdp") between 1 and 20000 and ("comm_call_signals"."answer_sdp" is null or length("comm_call_signals"."answer_sdp") between 1 and 20000))
);
--> statement-breakpoint
CREATE TABLE "comm_callbacks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"requested_by" uuid,
	"assignee_user_id" uuid,
	"preferred_at" timestamp with time zone NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"scheduled_for" timestamp with time zone,
	"done_at" timestamp with time zone,
	"done_by" uuid,
	"alerted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "comm_callbacks_status_check" CHECK ("comm_callbacks"."status" in ('pending', 'scheduled', 'done', 'cancelled')),
	CONSTRAINT "comm_callbacks_note_check" CHECK (length("comm_callbacks"."note") <= 500),
	CONSTRAINT "comm_callbacks_scheduled_check" CHECK ("comm_callbacks"."status" <> 'scheduled' or "comm_callbacks"."scheduled_for" is not null)
);
--> statement-breakpoint
CREATE TABLE "comm_calls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"caller_user_id" uuid NOT NULL,
	"callee_user_id" uuid NOT NULL,
	"direction" text NOT NULL,
	"callback_id" uuid,
	"status" text DEFAULT 'ringing' NOT NULL,
	"answered_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"ended_by" uuid,
	"alerted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "comm_calls_direction_check" CHECK ("comm_calls"."direction" in ('to_agency', 'to_client')),
	CONSTRAINT "comm_calls_status_check" CHECK ("comm_calls"."status" in ('ringing', 'accepted', 'declined', 'missed', 'cancelled', 'ended', 'failed')),
	CONSTRAINT "comm_calls_people_check" CHECK ("comm_calls"."caller_user_id" <> "comm_calls"."callee_user_id")
);
--> statement-breakpoint
CREATE TABLE "comm_voice_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"attachment_id" uuid NOT NULL,
	"created_by" uuid,
	"for_user_id" uuid,
	"duration_ms" integer DEFAULT 0 NOT NULL,
	"alerted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "comm_voice_notes_duration_check" CHECK ("comm_voice_notes"."duration_ms" between 0 and 600000)
);
--> statement-breakpoint
ALTER TABLE "media_assets" DROP CONSTRAINT "media_assets_mime_check";--> statement-breakpoint
ALTER TABLE "comm_call_settings" ADD CONSTRAINT "comm_call_settings_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_call_settings" ADD CONSTRAINT "comm_call_settings_user_id_profiles_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_call_signals" ADD CONSTRAINT "comm_call_signals_call_id_comm_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."comm_calls"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_call_signals" ADD CONSTRAINT "comm_call_signals_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_callbacks" ADD CONSTRAINT "comm_callbacks_conversation_id_comm_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."comm_conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_callbacks" ADD CONSTRAINT "comm_callbacks_message_id_comm_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."comm_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_callbacks" ADD CONSTRAINT "comm_callbacks_requested_by_profiles_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_callbacks" ADD CONSTRAINT "comm_callbacks_assignee_user_id_profiles_id_fk" FOREIGN KEY ("assignee_user_id") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_callbacks" ADD CONSTRAINT "comm_callbacks_done_by_profiles_id_fk" FOREIGN KEY ("done_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_callbacks" ADD CONSTRAINT "comm_callbacks_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_calls" ADD CONSTRAINT "comm_calls_conversation_id_comm_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."comm_conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_calls" ADD CONSTRAINT "comm_calls_caller_user_id_profiles_id_fk" FOREIGN KEY ("caller_user_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_calls" ADD CONSTRAINT "comm_calls_callee_user_id_profiles_id_fk" FOREIGN KEY ("callee_user_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_calls" ADD CONSTRAINT "comm_calls_callback_id_comm_callbacks_id_fk" FOREIGN KEY ("callback_id") REFERENCES "public"."comm_callbacks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_calls" ADD CONSTRAINT "comm_calls_ended_by_profiles_id_fk" FOREIGN KEY ("ended_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_calls" ADD CONSTRAINT "comm_calls_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_voice_notes" ADD CONSTRAINT "comm_voice_notes_conversation_id_comm_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."comm_conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_voice_notes" ADD CONSTRAINT "comm_voice_notes_message_id_comm_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."comm_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_voice_notes" ADD CONSTRAINT "comm_voice_notes_attachment_id_comm_attachments_id_fk" FOREIGN KEY ("attachment_id") REFERENCES "public"."comm_attachments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_voice_notes" ADD CONSTRAINT "comm_voice_notes_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_voice_notes" ADD CONSTRAINT "comm_voice_notes_for_user_id_profiles_id_fk" FOREIGN KEY ("for_user_id") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_voice_notes" ADD CONSTRAINT "comm_voice_notes_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "comm_call_settings_user_idx" ON "comm_call_settings" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "comm_callbacks_message_key" ON "comm_callbacks" USING btree ("message_id");--> statement-breakpoint
CREATE INDEX "comm_callbacks_conversation_idx" ON "comm_callbacks" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE INDEX "comm_callbacks_assignee_idx" ON "comm_callbacks" USING btree ("assignee_user_id","status");--> statement-breakpoint
CREATE INDEX "comm_calls_callee_idx" ON "comm_calls" USING btree ("callee_user_id","status","created_at");--> statement-breakpoint
CREATE INDEX "comm_calls_caller_idx" ON "comm_calls" USING btree ("caller_user_id","created_at");--> statement-breakpoint
CREATE INDEX "comm_calls_sub_account_idx" ON "comm_calls" USING btree ("sub_account_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "comm_voice_notes_message_key" ON "comm_voice_notes" USING btree ("message_id");--> statement-breakpoint
CREATE INDEX "comm_voice_notes_conversation_idx" ON "comm_voice_notes" USING btree ("conversation_id","created_at");--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_mime_check" CHECK ("media_assets"."mime" in ('image/png', 'image/jpeg', 'image/webp', 'image/gif', 'video/mp4', 'video/quicktime', 'application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'audio/webm', 'audio/mp4', 'audio/ogg', 'audio/mpeg'));