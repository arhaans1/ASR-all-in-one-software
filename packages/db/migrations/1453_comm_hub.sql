CREATE TABLE "comm_attachments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"message_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid,
	"media_asset_id" uuid,
	"bucket" text NOT NULL,
	"storage" text NOT NULL,
	"path" text NOT NULL,
	"file_name" text NOT NULL,
	"mime" text NOT NULL,
	"size_bytes" bigint DEFAULT 0 NOT NULL,
	"width" integer,
	"height" integer,
	"removed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "comm_attachments_bucket_check" CHECK ("comm_attachments"."bucket" in ('media', 'library')),
	CONSTRAINT "comm_attachments_storage_check" CHECK ("comm_attachments"."storage" in ('supabase', 'r2')),
	CONSTRAINT "comm_attachments_name_check" CHECK (length("comm_attachments"."file_name") between 1 and 200)
);
--> statement-breakpoint
CREATE TABLE "comm_conversation_members" (
	"conversation_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"agency_id" uuid NOT NULL,
	"role" text DEFAULT 'member' NOT NULL,
	"muted" boolean DEFAULT false NOT NULL,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "comm_conversation_members_conversation_id_user_id_pk" PRIMARY KEY("conversation_id","user_id"),
	CONSTRAINT "comm_conversation_members_role_check" CHECK ("comm_conversation_members"."role" in ('member', 'manager', 'setting'))
);
--> statement-breakpoint
CREATE TABLE "comm_conversations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"sub_account_id" uuid,
	"name" text,
	"dm_user_a" uuid,
	"dm_user_b" uuid,
	"created_by" uuid,
	"archived_at" timestamp with time zone,
	"last_message_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "comm_conversations_kind_check" CHECK ("comm_conversations"."kind" in ('client', 'internal_team', 'internal_group', 'dm')),
	CONSTRAINT "comm_conversations_client_check" CHECK (("comm_conversations"."kind" = 'client') = ("comm_conversations"."sub_account_id" is not null)),
	CONSTRAINT "comm_conversations_name_check" CHECK (("comm_conversations"."kind" = 'internal_group') = ("comm_conversations"."name" is not null) and ("comm_conversations"."name" is null or (length("comm_conversations"."name") between 1 and 60 and "comm_conversations"."name" = btrim("comm_conversations"."name")))),
	CONSTRAINT "comm_conversations_dm_check" CHECK (("comm_conversations"."kind" = 'dm') = ("comm_conversations"."dm_user_a" is not null and "comm_conversations"."dm_user_b" is not null) and ("comm_conversations"."dm_user_a" is null or "comm_conversations"."dm_user_a" < "comm_conversations"."dm_user_b")),
	CONSTRAINT "comm_conversations_archived_check" CHECK ("comm_conversations"."archived_at" is null or "comm_conversations"."kind" = 'internal_group')
);
--> statement-breakpoint
CREATE TABLE "comm_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"topic_id" uuid NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid,
	"author_user_id" uuid,
	"kind" text DEFAULT 'user' NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"parent_id" uuid,
	"also_in_topic" boolean DEFAULT false NOT NULL,
	"mentions" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"system_event" jsonb,
	"moved_from_topic_id" uuid,
	"moved_by" uuid,
	"moved_at" timestamp with time zone,
	"edited_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "comm_messages_kind_check" CHECK ("comm_messages"."kind" in ('user', 'system')),
	CONSTRAINT "comm_messages_body_check" CHECK (length("comm_messages"."body") <= 5000),
	CONSTRAINT "comm_messages_author_check" CHECK ("comm_messages"."kind" = 'user' or "comm_messages"."author_user_id" is null)
);
--> statement-breakpoint
CREATE TABLE "comm_presence" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"agency_id" uuid NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"active_topic_id" uuid
);
--> statement-breakpoint
CREATE TABLE "comm_push_queue" (
	"message_id" uuid PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"claimed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "comm_reads" (
	"user_id" uuid NOT NULL,
	"topic_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"last_read_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "comm_reads_user_id_topic_id_pk" PRIMARY KEY("user_id","topic_id")
);
--> statement-breakpoint
CREATE TABLE "comm_topics" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"agency_id" uuid NOT NULL,
	"name" text NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_by" uuid,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "comm_topics_name_check" CHECK (length("comm_topics"."name") between 1 and 40 and "comm_topics"."name" = btrim("comm_topics"."name") and left("comm_topics"."name", 1) <> '#' and strpos("comm_topics"."name", '/') = 0)
);
--> statement-breakpoint
ALTER TABLE "comm_attachments" ADD CONSTRAINT "comm_attachments_message_id_comm_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."comm_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_attachments" ADD CONSTRAINT "comm_attachments_conversation_id_comm_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."comm_conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_attachments" ADD CONSTRAINT "comm_attachments_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_attachments" ADD CONSTRAINT "comm_attachments_media_asset_id_media_assets_id_fk" FOREIGN KEY ("media_asset_id") REFERENCES "public"."media_assets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_attachments" ADD CONSTRAINT "comm_attachments_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_conversation_members" ADD CONSTRAINT "comm_conversation_members_conversation_id_comm_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."comm_conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_conversation_members" ADD CONSTRAINT "comm_conversation_members_user_id_profiles_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_conversation_members" ADD CONSTRAINT "comm_conversation_members_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_conversations" ADD CONSTRAINT "comm_conversations_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_conversations" ADD CONSTRAINT "comm_conversations_dm_user_a_profiles_id_fk" FOREIGN KEY ("dm_user_a") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_conversations" ADD CONSTRAINT "comm_conversations_dm_user_b_profiles_id_fk" FOREIGN KEY ("dm_user_b") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_conversations" ADD CONSTRAINT "comm_conversations_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_conversations" ADD CONSTRAINT "comm_conversations_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_messages" ADD CONSTRAINT "comm_messages_conversation_id_comm_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."comm_conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_messages" ADD CONSTRAINT "comm_messages_topic_id_comm_topics_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."comm_topics"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_messages" ADD CONSTRAINT "comm_messages_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_messages" ADD CONSTRAINT "comm_messages_author_user_id_profiles_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_messages" ADD CONSTRAINT "comm_messages_parent_id_comm_messages_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."comm_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_messages" ADD CONSTRAINT "comm_messages_moved_by_profiles_id_fk" FOREIGN KEY ("moved_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_messages" ADD CONSTRAINT "comm_messages_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_presence" ADD CONSTRAINT "comm_presence_user_id_profiles_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_presence" ADD CONSTRAINT "comm_presence_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_push_queue" ADD CONSTRAINT "comm_push_queue_message_id_comm_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."comm_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_reads" ADD CONSTRAINT "comm_reads_user_id_profiles_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_reads" ADD CONSTRAINT "comm_reads_topic_id_comm_topics_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."comm_topics"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_reads" ADD CONSTRAINT "comm_reads_conversation_id_comm_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."comm_conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_topics" ADD CONSTRAINT "comm_topics_conversation_id_comm_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."comm_conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_topics" ADD CONSTRAINT "comm_topics_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_topics" ADD CONSTRAINT "comm_topics_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "comm_attachments_path_key" ON "comm_attachments" USING btree ("bucket","path");--> statement-breakpoint
CREATE INDEX "comm_attachments_message_idx" ON "comm_attachments" USING btree ("message_id");--> statement-breakpoint
CREATE INDEX "comm_attachments_conversation_idx" ON "comm_attachments" USING btree ("conversation_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "comm_attachments_media_idx" ON "comm_attachments" USING btree ("media_asset_id");--> statement-breakpoint
CREATE INDEX "comm_conversation_members_user_idx" ON "comm_conversation_members" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "comm_conversations_client_key" ON "comm_conversations" USING btree ("sub_account_id") WHERE "comm_conversations"."kind" = 'client';--> statement-breakpoint
CREATE UNIQUE INDEX "comm_conversations_team_key" ON "comm_conversations" USING btree ("agency_id") WHERE "comm_conversations"."kind" = 'internal_team';--> statement-breakpoint
CREATE UNIQUE INDEX "comm_conversations_dm_key" ON "comm_conversations" USING btree ("agency_id","dm_user_a","dm_user_b") WHERE "comm_conversations"."kind" = 'dm';--> statement-breakpoint
CREATE INDEX "comm_conversations_agency_idx" ON "comm_conversations" USING btree ("agency_id","kind");--> statement-breakpoint
CREATE INDEX "comm_messages_topic_idx" ON "comm_messages" USING btree ("topic_id","created_at") WHERE "comm_messages"."parent_id" is null;--> statement-breakpoint
CREATE INDEX "comm_messages_parent_idx" ON "comm_messages" USING btree ("parent_id","created_at");--> statement-breakpoint
CREATE INDEX "comm_messages_conversation_idx" ON "comm_messages" USING btree ("conversation_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "comm_messages_search_idx" ON "comm_messages" USING gin (to_tsvector('simple', "body"));--> statement-breakpoint
CREATE INDEX "comm_push_queue_due_idx" ON "comm_push_queue" USING btree ("created_at") WHERE "comm_push_queue"."claimed_at" is null;--> statement-breakpoint
CREATE INDEX "comm_reads_conversation_idx" ON "comm_reads" USING btree ("user_id","conversation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "comm_topics_name_key" ON "comm_topics" USING btree ("conversation_id",lower("name")) WHERE "comm_topics"."archived_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "comm_topics_default_key" ON "comm_topics" USING btree ("conversation_id") WHERE "comm_topics"."is_default";--> statement-breakpoint
CREATE INDEX "comm_topics_conversation_idx" ON "comm_topics" USING btree ("conversation_id","position");