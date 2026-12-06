ALTER TABLE "workflows" ADD COLUMN "inbound_key" text;--> statement-breakpoint
ALTER TABLE "workflows" ADD COLUMN "inbound_sample" jsonb;--> statement-breakpoint
ALTER TABLE "workflows" ADD COLUMN "inbound_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "workflows" ADD CONSTRAINT "workflows_inbound_key_key" UNIQUE("inbound_key");
