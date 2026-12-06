ALTER TABLE "messages" ADD COLUMN "workflow_id" uuid;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "workflow_step_id" text;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "email_template_id" uuid;--> statement-breakpoint
ALTER TABLE "broadcasts" ADD COLUMN "template_id" uuid;