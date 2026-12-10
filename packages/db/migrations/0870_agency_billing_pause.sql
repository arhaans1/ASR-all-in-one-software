ALTER TABLE "agencies" ALTER COLUMN "client_grace_days" SET DEFAULT 0;--> statement-breakpoint
ALTER TABLE "agencies" ADD COLUMN "billing_paused_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agencies" ADD COLUMN "billing_pause_emailed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agency_subscriptions" ADD COLUMN "pay_url" text;--> statement-breakpoint
ALTER TABLE "agency_subscriptions" ADD CONSTRAINT "agency_subscriptions_pay_url_check" CHECK ("agency_subscriptions"."pay_url" IS NULL OR ("agency_subscriptions"."pay_url" LIKE 'https://%' AND length("agency_subscriptions"."pay_url") <= 2000));