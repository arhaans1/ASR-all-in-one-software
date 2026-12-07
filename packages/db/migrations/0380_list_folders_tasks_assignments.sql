-- Text-box list custom fields, automation folders, recurring tasks (docs/CONTACTS.md "Recurring tasks") and course
-- assignments (docs/COURSES.md "Assignments").
-- Prod already has workflows.folder from 0379_workflow_folders (applied before #402 merged), so the column and its check
-- are added only if missing / replaced.
ALTER TYPE "public"."custom_field_type" ADD VALUE 'list';--> statement-breakpoint
CREATE TABLE "assignment_submissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"enrollment_id" uuid NOT NULL,
	"lesson_id" uuid NOT NULL,
	"answer" text NOT NULL,
	"status" text DEFAULT 'submitted' NOT NULL,
	"feedback" text,
	"submitted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reviewed_at" timestamp with time zone,
	"reviewed_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "assignment_submissions_key" UNIQUE("enrollment_id","lesson_id"),
	CONSTRAINT "assignment_submissions_status_check" CHECK ("assignment_submissions"."status" in ('submitted', 'approved', 'changes')),
	CONSTRAINT "assignment_submissions_answer_check" CHECK (char_length("assignment_submissions"."answer") between 1 and 10000),
	CONSTRAINT "assignment_submissions_feedback_check" CHECK (char_length("assignment_submissions"."feedback") <= 5000)
);
--> statement-breakpoint
ALTER TABLE "contact_tasks" ADD COLUMN "repeat_every" integer;--> statement-breakpoint
ALTER TABLE "contact_tasks" ADD COLUMN "repeat_unit" text;--> statement-breakpoint
ALTER TABLE "contact_tasks" ADD COLUMN "next_task_id" uuid;--> statement-breakpoint
ALTER TABLE "workflows" ADD COLUMN IF NOT EXISTS "folder" text;--> statement-breakpoint
ALTER TABLE "course_lessons" ADD COLUMN "assignment" jsonb;--> statement-breakpoint
ALTER TABLE "assignment_submissions" ADD CONSTRAINT "assignment_submissions_enrollment_id_course_enrollments_id_fk" FOREIGN KEY ("enrollment_id") REFERENCES "public"."course_enrollments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignment_submissions" ADD CONSTRAINT "assignment_submissions_lesson_id_course_lessons_id_fk" FOREIGN KEY ("lesson_id") REFERENCES "public"."course_lessons"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignment_submissions" ADD CONSTRAINT "assignment_submissions_reviewed_by_profiles_id_fk" FOREIGN KEY ("reviewed_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assignment_submissions" ADD CONSTRAINT "assignment_submissions_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "assignment_submissions_lesson_idx" ON "assignment_submissions" USING btree ("lesson_id","status");--> statement-breakpoint
ALTER TABLE "contact_tasks" ADD CONSTRAINT "contact_tasks_next_task_fk" FOREIGN KEY ("next_task_id") REFERENCES "public"."contact_tasks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_tasks" ADD CONSTRAINT "contact_tasks_repeat_check" CHECK (("contact_tasks"."repeat_every" is null and "contact_tasks"."repeat_unit" is null) or ("contact_tasks"."repeat_every" between 1 and 365 and "contact_tasks"."repeat_unit" in ('days', 'weeks', 'months', 'years')));--> statement-breakpoint
ALTER TABLE "contact_tasks" ADD CONSTRAINT "contact_tasks_repeat_due_check" CHECK ("contact_tasks"."repeat_every" is null or "contact_tasks"."due_at" is not null);--> statement-breakpoint
ALTER TABLE "workflows" DROP CONSTRAINT IF EXISTS "workflows_folder_check";--> statement-breakpoint
ALTER TABLE "workflows" ADD CONSTRAINT "workflows_folder_check" CHECK ("workflows"."folder" is null or char_length("workflows"."folder") between 1 and 40);