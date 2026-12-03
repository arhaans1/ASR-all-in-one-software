ALTER TABLE "agencies" ADD COLUMN "client_grace_days" integer DEFAULT 7 NOT NULL;--> statement-breakpoint
ALTER TABLE "sub_accounts" ADD COLUMN "billing_subscription_id" uuid;--> statement-breakpoint
ALTER TABLE "sub_accounts" ADD COLUMN "billing_paused_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sub_accounts" ADD COLUMN "billing_pause_reason" text;--> statement-breakpoint
CREATE INDEX "sub_accounts_billing_subscription_idx" ON "sub_accounts" USING btree ("billing_subscription_id");--> statement-breakpoint
ALTER TABLE "agencies" ADD CONSTRAINT "agencies_client_grace_days_check" CHECK ("agencies"."client_grace_days" between 0 and 60);--> statement-breakpoint
ALTER TABLE "sub_accounts" ADD CONSTRAINT "sub_accounts_billing_pause_reason_check" CHECK ("sub_accounts"."billing_pause_reason" is null or "sub_accounts"."billing_pause_reason" in ('payment_failed', 'cancelled', 'manual'));