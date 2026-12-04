ALTER TABLE "email_settings" ADD COLUMN "inbound_replies" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "email_settings" ADD COLUMN "inbound_forward_to" text;--> statement-breakpoint
ALTER TABLE "email_settings" ADD COLUMN "inbound_create_contacts" boolean DEFAULT false NOT NULL;