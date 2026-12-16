ALTER TABLE "team_tasks" ADD COLUMN "archived_at" timestamp with time zone;--> statement-breakpoint
CREATE UNIQUE INDEX "team_tasks_project_task_idx" ON "team_tasks" USING btree ("project_task_id");