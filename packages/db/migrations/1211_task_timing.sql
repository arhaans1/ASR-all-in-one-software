ALTER TABLE "project_tasks" ADD COLUMN "start_days" integer;--> statement-breakpoint
ALTER TABLE "project_tasks" ADD COLUMN "duration_days" integer;--> statement-breakpoint
ALTER TABLE "project_tasks" ADD COLUMN "depends_on" uuid;--> statement-breakpoint
ALTER TABLE "project_tasks" ADD CONSTRAINT "project_tasks_depends_on_fk" FOREIGN KEY ("depends_on") REFERENCES "public"."project_tasks"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_tasks" ADD CONSTRAINT "project_tasks_start_days_check" CHECK ("project_tasks"."start_days" is null or "project_tasks"."start_days" between 0 and 365);--> statement-breakpoint
ALTER TABLE "project_tasks" ADD CONSTRAINT "project_tasks_duration_days_check" CHECK ("project_tasks"."duration_days" is null or "project_tasks"."duration_days" between 1 and 365);