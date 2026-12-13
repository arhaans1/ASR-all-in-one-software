CREATE TABLE "ai_build_checkpoints" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"turn" integer NOT NULL,
	"version" integer NOT NULL,
	"summary" text DEFAULT '' NOT NULL,
	"pages" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"assets" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_build_checkpoints_version_key" UNIQUE("session_id","version")
);
--> statement-breakpoint
CREATE TABLE "ai_build_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"session_id" uuid NOT NULL,
	"turn" integer NOT NULL,
	"seq" integer NOT NULL,
	"role" text NOT NULL,
	"content" jsonb NOT NULL,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_build_messages_seq_key" UNIQUE("session_id","seq"),
	CONSTRAINT "ai_build_messages_role_check" CHECK ("ai_build_messages"."role" in ('user', 'assistant', 'tool'))
);
--> statement-breakpoint
CREATE TABLE "ai_build_sessions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"title" text DEFAULT 'New build' NOT NULL,
	"target_kind" text,
	"target_id" uuid,
	"mode" text DEFAULT 'html' NOT NULL,
	"provider" text,
	"model" text,
	"status" text DEFAULT 'idle' NOT NULL,
	"last_error" text,
	"version" integer DEFAULT 0 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_build_sessions_id_sub_account_key" UNIQUE("id","sub_account_id"),
	CONSTRAINT "ai_build_sessions_target_kind_check" CHECK ("ai_build_sessions"."target_kind" is null or "ai_build_sessions"."target_kind" in ('funnel', 'website', 'page')),
	CONSTRAINT "ai_build_sessions_mode_check" CHECK ("ai_build_sessions"."mode" in ('html', 'blocks')),
	CONSTRAINT "ai_build_sessions_status_check" CHECK ("ai_build_sessions"."status" in ('idle', 'running', 'error')),
	CONSTRAINT "ai_build_sessions_title_check" CHECK (char_length("ai_build_sessions"."title") between 1 and 120)
);
--> statement-breakpoint
ALTER TABLE "ai_build_checkpoints" ADD CONSTRAINT "ai_build_checkpoints_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_build_checkpoints" ADD CONSTRAINT "ai_build_checkpoints_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_build_checkpoints" ADD CONSTRAINT "ai_build_checkpoints_session_fk" FOREIGN KEY ("session_id","sub_account_id") REFERENCES "public"."ai_build_sessions"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_build_messages" ADD CONSTRAINT "ai_build_messages_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_build_messages" ADD CONSTRAINT "ai_build_messages_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_build_messages" ADD CONSTRAINT "ai_build_messages_session_fk" FOREIGN KEY ("session_id","sub_account_id") REFERENCES "public"."ai_build_sessions"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_build_sessions" ADD CONSTRAINT "ai_build_sessions_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ai_build_sessions" ADD CONSTRAINT "ai_build_sessions_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ai_build_checkpoints_sub_account_idx" ON "ai_build_checkpoints" USING btree ("sub_account_id");--> statement-breakpoint
CREATE INDEX "ai_build_messages_sub_account_idx" ON "ai_build_messages" USING btree ("sub_account_id");--> statement-breakpoint
CREATE INDEX "ai_build_sessions_sub_account_idx" ON "ai_build_sessions" USING btree ("sub_account_id","updated_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "ai_build_sessions_target_idx" ON "ai_build_sessions" USING btree ("sub_account_id","target_id");