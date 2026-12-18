CREATE TABLE "comm_meetings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"conversation_id" uuid NOT NULL,
	"topic_id" uuid,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid,
	"message_id" uuid,
	"title" text NOT NULL,
	"notes" text DEFAULT '' NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"time_zone" text DEFAULT 'Asia/Kolkata' NOT NULL,
	"agency_guest_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"client_guest_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"want_meet" boolean DEFAULT true NOT NULL,
	"meet_url" text,
	"calendar_event_id" text,
	"calendar_link" text,
	"invite_status" text DEFAULT 'pending' NOT NULL,
	"invite_error" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "comm_meetings_times_check" CHECK ("comm_meetings"."ends_at" > "comm_meetings"."starts_at" and "comm_meetings"."ends_at" <= "comm_meetings"."starts_at" + interval '12 hours'),
	CONSTRAINT "comm_meetings_title_check" CHECK (length("comm_meetings"."title") between 1 and 200),
	CONSTRAINT "comm_meetings_invite_status_check" CHECK ("comm_meetings"."invite_status" in ('pending', 'sent', 'no_calendar', 'failed')),
	CONSTRAINT "comm_meetings_meet_url_check" CHECK ("comm_meetings"."meet_url" is null or "comm_meetings"."meet_url" like 'https://%')
);
--> statement-breakpoint
CREATE TABLE "comm_tickets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"conversation_id" uuid NOT NULL,
	"message_id" uuid,
	"number" integer NOT NULL,
	"title" text NOT NULL,
	"priority" text DEFAULT 'medium' NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"project_id" uuid,
	"project_task_id" uuid,
	"team_task_id" uuid,
	"assignee_id" uuid,
	"show_to_client" boolean DEFAULT false NOT NULL,
	"include_context" boolean DEFAULT false NOT NULL,
	"created_by" uuid,
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "comm_tickets_priority_check" CHECK ("comm_tickets"."priority" in ('low', 'medium', 'high', 'urgent')),
	CONSTRAINT "comm_tickets_status_check" CHECK ("comm_tickets"."status" in ('open', 'in_progress', 'done')),
	CONSTRAINT "comm_tickets_title_check" CHECK (length("comm_tickets"."title") between 1 and 200)
);
--> statement-breakpoint
ALTER TABLE "comm_meetings" ADD CONSTRAINT "comm_meetings_conversation_id_comm_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."comm_conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_meetings" ADD CONSTRAINT "comm_meetings_topic_id_comm_topics_id_fk" FOREIGN KEY ("topic_id") REFERENCES "public"."comm_topics"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_meetings" ADD CONSTRAINT "comm_meetings_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_meetings" ADD CONSTRAINT "comm_meetings_message_id_comm_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."comm_messages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_meetings" ADD CONSTRAINT "comm_meetings_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_meetings" ADD CONSTRAINT "comm_meetings_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_tickets" ADD CONSTRAINT "comm_tickets_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_tickets" ADD CONSTRAINT "comm_tickets_conversation_id_comm_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."comm_conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_tickets" ADD CONSTRAINT "comm_tickets_message_id_comm_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."comm_messages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_tickets" ADD CONSTRAINT "comm_tickets_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_tickets" ADD CONSTRAINT "comm_tickets_project_task_id_project_tasks_id_fk" FOREIGN KEY ("project_task_id") REFERENCES "public"."project_tasks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_tickets" ADD CONSTRAINT "comm_tickets_team_task_id_team_tasks_id_fk" FOREIGN KEY ("team_task_id") REFERENCES "public"."team_tasks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_tickets" ADD CONSTRAINT "comm_tickets_assignee_id_profiles_id_fk" FOREIGN KEY ("assignee_id") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_tickets" ADD CONSTRAINT "comm_tickets_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "comm_tickets" ADD CONSTRAINT "comm_tickets_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "comm_meetings_message_idx" ON "comm_meetings" USING btree ("message_id");--> statement-breakpoint
CREATE INDEX "comm_meetings_conversation_idx" ON "comm_meetings" USING btree ("conversation_id","starts_at");--> statement-breakpoint
CREATE UNIQUE INDEX "comm_tickets_number_idx" ON "comm_tickets" USING btree ("agency_id","number");--> statement-breakpoint
CREATE INDEX "comm_tickets_message_idx" ON "comm_tickets" USING btree ("message_id");--> statement-breakpoint
CREATE INDEX "comm_tickets_conversation_idx" ON "comm_tickets" USING btree ("conversation_id","created_at");--> statement-breakpoint
CREATE INDEX "comm_tickets_sub_account_idx" ON "comm_tickets" USING btree ("sub_account_id","created_at");--> statement-breakpoint
CREATE INDEX "comm_tickets_project_task_idx" ON "comm_tickets" USING btree ("project_task_id");--> statement-breakpoint
CREATE INDEX "comm_tickets_team_task_idx" ON "comm_tickets" USING btree ("team_task_id");