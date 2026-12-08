CREATE TABLE "manual_actions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"workflow_id" uuid NOT NULL,
	"enrollment_id" uuid NOT NULL,
	"step_index" integer NOT NULL,
	"contact_id" uuid NOT NULL,
	"kind" text DEFAULT 'call' NOT NULL,
	"title" text NOT NULL,
	"instructions" text DEFAULT '' NOT NULL,
	"assigned_user_id" uuid,
	"status" text DEFAULT 'pending' NOT NULL,
	"note" text DEFAULT '' NOT NULL,
	"completed_at" timestamp with time zone,
	"completed_by" uuid,
	"resumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "manual_actions_kind_check" CHECK ("manual_actions"."kind" in ('call', 'whatsapp', 'email', 'other')),
	CONSTRAINT "manual_actions_status_check" CHECK ("manual_actions"."status" in ('pending', 'done', 'skipped', 'cancelled')),
	CONSTRAINT "manual_actions_note_check" CHECK (char_length("manual_actions"."note") <= 2000)
);
--> statement-breakpoint
ALTER TABLE "manual_actions" ADD CONSTRAINT "manual_actions_enrollment_id_workflow_enrollments_id_fk" FOREIGN KEY ("enrollment_id") REFERENCES "public"."workflow_enrollments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manual_actions" ADD CONSTRAINT "manual_actions_assigned_user_id_profiles_id_fk" FOREIGN KEY ("assigned_user_id") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manual_actions" ADD CONSTRAINT "manual_actions_completed_by_profiles_id_fk" FOREIGN KEY ("completed_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manual_actions" ADD CONSTRAINT "manual_actions_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manual_actions" ADD CONSTRAINT "manual_actions_workflow_fk" FOREIGN KEY ("workflow_id","sub_account_id") REFERENCES "public"."workflows"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "manual_actions" ADD CONSTRAINT "manual_actions_contact_fk" FOREIGN KEY ("contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "manual_actions_live_key" ON "manual_actions" USING btree ("enrollment_id","step_index") WHERE "manual_actions"."resumed_at" is null;--> statement-breakpoint
CREATE INDEX "manual_actions_queue_idx" ON "manual_actions" USING btree ("sub_account_id","status","created_at");--> statement-breakpoint
CREATE INDEX "manual_actions_contact_idx" ON "manual_actions" USING btree ("contact_id");