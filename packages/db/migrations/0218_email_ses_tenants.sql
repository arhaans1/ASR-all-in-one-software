ALTER TABLE "email_settings" ADD COLUMN "ses_tenant" text;--> statement-breakpoint
ALTER TABLE "email_settings" ADD COLUMN "ses_tenant_resources" text[] DEFAULT '{}'::text[] NOT NULL;