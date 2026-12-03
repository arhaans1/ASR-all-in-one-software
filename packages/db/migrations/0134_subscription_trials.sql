ALTER TABLE "products" ADD COLUMN "trial_days" integer;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "trial_days" integer;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "trial_ends_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_trial_check" CHECK ("products"."trial_days" is null or ("products"."billing" = 'subscription' and "products"."trial_days" between 1 and 365));--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_trial_check" CHECK ("subscriptions"."trial_days" is null or "subscriptions"."trial_days" between 1 and 365);