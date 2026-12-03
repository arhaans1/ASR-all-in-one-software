ALTER TABLE "agency_subscriptions" ADD COLUMN "pending_plan" text;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "plan_group" text;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "change_product_id" uuid;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "change_mode" text;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "change_requested_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "change_sent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "change_confirmed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_change_product_id_products_id_fk" FOREIGN KEY ("change_product_id") REFERENCES "public"."products"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_subscriptions" ADD CONSTRAINT "agency_subscriptions_pending_plan_check" CHECK ("agency_subscriptions"."pending_plan" is null or "agency_subscriptions"."pending_plan" in ('starter', 'pro'));--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_change_mode_check" CHECK ("subscriptions"."change_mode" is null or "subscriptions"."change_mode" in ('now', 'cycle_end'));