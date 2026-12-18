CREATE TABLE "member_inboxes" (
	"contact_id" uuid PRIMARY KEY NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"realtime_topic" text DEFAULT replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '') NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "member_inboxes_topic_key" UNIQUE("realtime_topic")
);
--> statement-breakpoint
CREATE TABLE "member_message_attachments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"thread_id" uuid NOT NULL,
	"message_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"storage_key" text NOT NULL,
	"file_name" text NOT NULL,
	"mime" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"width" integer,
	"height" integer,
	"duration_ms" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "member_message_attachments_key_key" UNIQUE("storage_key"),
	CONSTRAINT "member_message_attachments_kind_check" CHECK ("member_message_attachments"."kind" in ('image', 'file', 'voice')),
	CONSTRAINT "member_message_attachments_name_check" CHECK (length("member_message_attachments"."file_name") between 1 and 200),
	CONSTRAINT "member_message_attachments_size_check" CHECK ("member_message_attachments"."size_bytes" between 1 and 26214400)
);
--> statement-breakpoint
CREATE TABLE "member_message_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"portal_id" uuid NOT NULL,
	"reporter_contact_id" uuid NOT NULL,
	"reported_contact_id" uuid,
	"thread_id" uuid NOT NULL,
	"message_id" uuid,
	"reason" text NOT NULL,
	"note" text,
	"snapshot" text,
	"status" text DEFAULT 'open' NOT NULL,
	"resolved_at" timestamp with time zone,
	"resolved_by" uuid,
	"resolution_note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "member_message_reports_reason_check" CHECK ("member_message_reports"."reason" in ('spam', 'harassment', 'inappropriate', 'scam', 'other')),
	CONSTRAINT "member_message_reports_status_check" CHECK ("member_message_reports"."status" in ('open', 'resolved', 'dismissed')),
	CONSTRAINT "member_message_reports_note_check" CHECK ("member_message_reports"."note" is null or char_length("member_message_reports"."note") <= 1000),
	CONSTRAINT "member_message_reports_snapshot_check" CHECK ("member_message_reports"."snapshot" is null or char_length("member_message_reports"."snapshot") <= 2000),
	CONSTRAINT "member_message_reports_resolution_check" CHECK ("member_message_reports"."resolution_note" is null or char_length("member_message_reports"."resolution_note") <= 1000)
);
--> statement-breakpoint
CREATE TABLE "member_thread_members" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"thread_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"role" text DEFAULT 'member' NOT NULL,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_read_at" timestamp with time zone,
	"muted" boolean DEFAULT false NOT NULL,
	"pinned" boolean DEFAULT false NOT NULL,
	"archived" boolean DEFAULT false NOT NULL,
	"left_at" timestamp with time zone,
	"emailed_at" timestamp with time zone,
	CONSTRAINT "member_thread_members_pkey" PRIMARY KEY("thread_id","contact_id"),
	CONSTRAINT "member_thread_members_role_check" CHECK ("member_thread_members"."role" in ('owner', 'admin', 'member'))
);
--> statement-breakpoint
CREATE TABLE "member_thread_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"thread_id" uuid NOT NULL,
	"sender_contact_id" uuid NOT NULL,
	"body" text,
	"reply_to_id" uuid,
	"kind" text DEFAULT 'text' NOT NULL,
	"edited_at" timestamp with time zone,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "member_thread_messages_id_thread_key" UNIQUE("id","thread_id"),
	CONSTRAINT "member_thread_messages_kind_check" CHECK ("member_thread_messages"."kind" in ('text', 'image', 'file', 'voice', 'system')),
	CONSTRAINT "member_thread_messages_body_check" CHECK ("member_thread_messages"."body" is null or char_length("member_thread_messages"."body") between 1 and 2000),
	CONSTRAINT "member_thread_messages_content_check" CHECK ("member_thread_messages"."body" is not null or "member_thread_messages"."kind" in ('image', 'file', 'voice') or "member_thread_messages"."deleted_at" is not null)
);
--> statement-breakpoint
CREATE TABLE "member_threads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"portal_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"contact_a" uuid,
	"contact_b" uuid,
	"title" text,
	"photo_key" text,
	"created_by_contact_id" uuid,
	"realtime_topic" text DEFAULT replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '') NOT NULL,
	"last_message_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "member_threads_id_sub_account_key" UNIQUE("id","sub_account_id"),
	CONSTRAINT "member_threads_topic_key" UNIQUE("realtime_topic"),
	CONSTRAINT "member_threads_kind_check" CHECK ("member_threads"."kind" in ('dm', 'group')),
	CONSTRAINT "member_threads_shape_check" CHECK (("member_threads"."kind" = 'dm' and "member_threads"."contact_a" is not null and "member_threads"."contact_b" is not null and "member_threads"."contact_a" < "member_threads"."contact_b" and "member_threads"."title" is null)
        or ("member_threads"."kind" = 'group' and "member_threads"."contact_a" is null and "member_threads"."contact_b" is null and length(btrim("member_threads"."title")) between 1 and 80)),
	CONSTRAINT "member_threads_photo_check" CHECK ("member_threads"."photo_key" is null or length("member_threads"."photo_key") <= 300)
);
--> statement-breakpoint
ALTER TABLE "communities" ADD COLUMN "member_group_chat_mode" text DEFAULT 'everyone' NOT NULL;--> statement-breakpoint
ALTER TABLE "member_inboxes" ADD CONSTRAINT "member_inboxes_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_inboxes" ADD CONSTRAINT "member_inboxes_contact_fk" FOREIGN KEY ("contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_message_attachments" ADD CONSTRAINT "member_message_attachments_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_message_attachments" ADD CONSTRAINT "member_message_attachments_message_fk" FOREIGN KEY ("message_id","thread_id") REFERENCES "public"."member_thread_messages"("id","thread_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_message_attachments" ADD CONSTRAINT "member_message_attachments_thread_fk" FOREIGN KEY ("thread_id","sub_account_id") REFERENCES "public"."member_threads"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_message_reports" ADD CONSTRAINT "member_message_reports_message_id_member_thread_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."member_thread_messages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_message_reports" ADD CONSTRAINT "member_message_reports_resolved_by_profiles_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_message_reports" ADD CONSTRAINT "member_message_reports_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_message_reports" ADD CONSTRAINT "member_message_reports_portal_fk" FOREIGN KEY ("portal_id","sub_account_id") REFERENCES "public"."portals"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_message_reports" ADD CONSTRAINT "member_message_reports_thread_fk" FOREIGN KEY ("thread_id","sub_account_id") REFERENCES "public"."member_threads"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_message_reports" ADD CONSTRAINT "member_message_reports_reporter_fk" FOREIGN KEY ("reporter_contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_message_reports" ADD CONSTRAINT "member_message_reports_reported_fk" FOREIGN KEY ("reported_contact_id") REFERENCES "public"."contacts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_thread_members" ADD CONSTRAINT "member_thread_members_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_thread_members" ADD CONSTRAINT "member_thread_members_thread_fk" FOREIGN KEY ("thread_id","sub_account_id") REFERENCES "public"."member_threads"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_thread_members" ADD CONSTRAINT "member_thread_members_contact_fk" FOREIGN KEY ("contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_thread_messages" ADD CONSTRAINT "member_thread_messages_reply_to_id_member_thread_messages_id_fk" FOREIGN KEY ("reply_to_id") REFERENCES "public"."member_thread_messages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_thread_messages" ADD CONSTRAINT "member_thread_messages_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_thread_messages" ADD CONSTRAINT "member_thread_messages_thread_fk" FOREIGN KEY ("thread_id","sub_account_id") REFERENCES "public"."member_threads"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_thread_messages" ADD CONSTRAINT "member_thread_messages_sender_fk" FOREIGN KEY ("sender_contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_threads" ADD CONSTRAINT "member_threads_created_by_contact_id_contacts_id_fk" FOREIGN KEY ("created_by_contact_id") REFERENCES "public"."contacts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_threads" ADD CONSTRAINT "member_threads_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_threads" ADD CONSTRAINT "member_threads_portal_fk" FOREIGN KEY ("portal_id","sub_account_id") REFERENCES "public"."portals"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_threads" ADD CONSTRAINT "member_threads_contact_a_fk" FOREIGN KEY ("contact_a","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "member_threads" ADD CONSTRAINT "member_threads_contact_b_fk" FOREIGN KEY ("contact_b","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "member_message_attachments_message_idx" ON "member_message_attachments" USING btree ("message_id");--> statement-breakpoint
CREATE INDEX "member_message_attachments_thread_idx" ON "member_message_attachments" USING btree ("thread_id");--> statement-breakpoint
CREATE INDEX "member_message_reports_sub_account_idx" ON "member_message_reports" USING btree ("sub_account_id","status","created_at");--> statement-breakpoint
CREATE INDEX "member_message_reports_thread_idx" ON "member_message_reports" USING btree ("thread_id");--> statement-breakpoint
CREATE INDEX "member_thread_members_contact_idx" ON "member_thread_members" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "member_thread_messages_thread_idx" ON "member_thread_messages" USING btree ("thread_id","created_at");--> statement-breakpoint
CREATE INDEX "member_thread_messages_sender_idx" ON "member_thread_messages" USING btree ("sender_contact_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "member_threads_dm_key" ON "member_threads" USING btree ("portal_id","contact_a","contact_b") WHERE kind = 'dm';--> statement-breakpoint
CREATE INDEX "member_threads_sub_account_idx" ON "member_threads" USING btree ("sub_account_id","last_message_at");--> statement-breakpoint
CREATE INDEX "member_threads_contact_b_idx" ON "member_threads" USING btree ("contact_b");--> statement-breakpoint
ALTER TABLE "communities" ADD CONSTRAINT "communities_member_group_chat_mode_check" CHECK ("communities"."member_group_chat_mode" in ('everyone', 'team', 'off'));