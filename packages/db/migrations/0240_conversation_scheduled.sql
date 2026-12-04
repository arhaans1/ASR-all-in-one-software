ALTER TABLE "messages" DROP CONSTRAINT "messages_status_check";--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "scheduled_for" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "messages" ADD COLUMN "template" jsonb;--> statement-breakpoint
CREATE INDEX "messages_scheduled_idx" ON "messages" USING btree ("scheduled_for") WHERE "messages"."status" = 'scheduled';--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_scheduled_check" CHECK (("messages"."status" = 'scheduled') <= ("messages"."scheduled_for" is not null));--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_status_check" CHECK ("messages"."status" in ('queued', 'sent', 'delivered', 'read', 'failed', 'received', 'scheduled', 'cancelled'));