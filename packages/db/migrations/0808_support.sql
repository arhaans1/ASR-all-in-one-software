CREATE TABLE "agency_support_settings" (
	"agency_id" uuid PRIMARY KEY NOT NULL,
	"client_support" text DEFAULT 'asr' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agency_support_settings_client_check" CHECK ("agency_support_settings"."client_support" in ('asr', 'off'))
);
--> statement-breakpoint
CREATE TABLE "support_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"thread_id" uuid NOT NULL,
	"author_kind" text NOT NULL,
	"author_id" uuid,
	"body" text NOT NULL,
	"internal" boolean DEFAULT false NOT NULL,
	"via" text DEFAULT 'app' NOT NULL,
	"email_message_id" text,
	"article_slugs" text[] DEFAULT '{}'::text[] NOT NULL,
	"emailed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "support_messages_email_key" UNIQUE("email_message_id"),
	CONSTRAINT "support_messages_author_check" CHECK ("support_messages"."author_kind" in ('customer', 'staff', 'ai', 'system')),
	CONSTRAINT "support_messages_via_check" CHECK ("support_messages"."via" in ('app', 'email', 'mcp', 'chat')),
	CONSTRAINT "support_messages_body_check" CHECK (length("support_messages"."body") between 1 and 20000)
);
--> statement-breakpoint
CREATE TABLE "support_notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"staff_id" uuid NOT NULL,
	"thread_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"read_at" timestamp with time zone,
	"emailed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "support_notifications_kind_check" CHECK ("support_notifications"."kind" in ('new_ticket', 'handoff', 'customer_reply', 'assigned'))
);
--> statement-breakpoint
CREATE TABLE "support_threads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"number" bigint GENERATED ALWAYS AS IDENTITY (sequence name "support_threads_number_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1001 CACHE 1),
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid,
	"requester_id" uuid,
	"kind" text DEFAULT 'ticket' NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"priority" text DEFAULT 'normal' NOT NULL,
	"subject" text NOT NULL,
	"channel" text DEFAULT 'app' NOT NULL,
	"assigned_to" uuid,
	"last_customer_at" timestamp with time zone,
	"last_staff_at" timestamp with time zone,
	"customer_read_at" timestamp with time zone,
	"staff_read_at" timestamp with time zone,
	"solved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "support_threads_number_key" UNIQUE("number"),
	CONSTRAINT "support_threads_kind_check" CHECK ("support_threads"."kind" in ('chat', 'ticket')),
	CONSTRAINT "support_threads_status_check" CHECK ("support_threads"."status" in ('bot', 'open', 'pending', 'solved')),
	CONSTRAINT "support_threads_priority_check" CHECK ("support_threads"."priority" in ('normal', 'high')),
	CONSTRAINT "support_threads_channel_check" CHECK ("support_threads"."channel" in ('app', 'chat', 'email', 'mcp')),
	CONSTRAINT "support_threads_subject_check" CHECK (length("support_threads"."subject") between 1 and 200)
);
--> statement-breakpoint
ALTER TABLE "agency_support_settings" ADD CONSTRAINT "agency_support_settings_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_messages" ADD CONSTRAINT "support_messages_thread_id_support_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."support_threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_messages" ADD CONSTRAINT "support_messages_author_id_profiles_id_fk" FOREIGN KEY ("author_id") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_notifications" ADD CONSTRAINT "support_notifications_staff_id_profiles_id_fk" FOREIGN KEY ("staff_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_notifications" ADD CONSTRAINT "support_notifications_thread_id_support_threads_id_fk" FOREIGN KEY ("thread_id") REFERENCES "public"."support_threads"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_threads" ADD CONSTRAINT "support_threads_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_threads" ADD CONSTRAINT "support_threads_requester_id_profiles_id_fk" FOREIGN KEY ("requester_id") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_threads" ADD CONSTRAINT "support_threads_assigned_to_profiles_id_fk" FOREIGN KEY ("assigned_to") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "support_threads" ADD CONSTRAINT "support_threads_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "support_messages_thread_idx" ON "support_messages" USING btree ("thread_id","created_at");--> statement-breakpoint
CREATE INDEX "support_notifications_staff_idx" ON "support_notifications" USING btree ("staff_id","read_at");--> statement-breakpoint
CREATE INDEX "support_notifications_email_idx" ON "support_notifications" USING btree ("emailed_at","created_at");--> statement-breakpoint
CREATE INDEX "support_threads_inbox_idx" ON "support_threads" USING btree ("status","updated_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "support_threads_agency_idx" ON "support_threads" USING btree ("agency_id","updated_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "support_threads_requester_idx" ON "support_threads" USING btree ("requester_id","updated_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "support_threads_assigned_idx" ON "support_threads" USING btree ("assigned_to","status");