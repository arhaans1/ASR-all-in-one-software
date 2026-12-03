CREATE TABLE "subscriptions" (
	"id" uuid PRIMARY KEY NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"product_id" uuid,
	"product_name" text NOT NULL,
	"contact_id" uuid,
	"provider" text NOT NULL,
	"provider_ref" text NOT NULL,
	"provider_subscription_id" text,
	"billing" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"amount" integer NOT NULL,
	"currency" text NOT NULL,
	"interval" text NOT NULL,
	"interval_count" integer NOT NULL,
	"total_count" integer,
	"paid_count" integer DEFAULT 0 NOT NULL,
	"end_revokes_access" boolean DEFAULT true NOT NULL,
	"customer" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"current_period_end" timestamp with time zone,
	"cancel_at_period_end" boolean DEFAULT false NOT NULL,
	"cancel_requested_at" timestamp with time zone,
	"cancel_requested_by" uuid,
	"cancel_mode" text,
	"cancel_sent_at" timestamp with time zone,
	"last_error" text,
	"started_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "subscriptions_id_sub_account_key" UNIQUE("id","sub_account_id"),
	CONSTRAINT "subscriptions_provider_ref_key" UNIQUE("provider","provider_ref"),
	CONSTRAINT "subscriptions_provider_check" CHECK ("subscriptions"."provider" in ('razorpay', 'stripe')),
	CONSTRAINT "subscriptions_billing_check" CHECK ("subscriptions"."billing" in ('subscription', 'instalments')),
	CONSTRAINT "subscriptions_status_check" CHECK ("subscriptions"."status" in ('pending', 'active', 'past_due', 'cancelled', 'completed')),
	CONSTRAINT "subscriptions_interval_check" CHECK ("subscriptions"."interval" in ('week', 'month', 'year') and "subscriptions"."interval_count" between 1 and 12),
	CONSTRAINT "subscriptions_counts_check" CHECK ("subscriptions"."paid_count" >= 0 and ("subscriptions"."total_count" is null or "subscriptions"."total_count" between 2 and 60)),
	CONSTRAINT "subscriptions_cancel_mode_check" CHECK ("subscriptions"."cancel_mode" is null or "subscriptions"."cancel_mode" in ('now', 'period_end'))
);
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "subscription_id" uuid;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "subscription_seq" integer;--> statement-breakpoint
ALTER TABLE "payment_accounts" ADD COLUMN "has_webhook_secret" boolean GENERATED ALWAYS AS (encrypted_webhook_secret is not null) STORED;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "billing" text DEFAULT 'one_time' NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "billing_interval" text;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "billing_interval_count" integer;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "instalment_count" integer;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "end_revokes_access" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "razorpay_plan_id" text;--> statement-breakpoint
ALTER TABLE "products" ADD COLUMN "razorpay_plan_key" text;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_cancel_requested_by_profiles_id_fk" FOREIGN KEY ("cancel_requested_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "subscriptions_provider_sub_key" ON "subscriptions" USING btree ("sub_account_id","provider","provider_subscription_id") WHERE "subscriptions"."provider_subscription_id" is not null;--> statement-breakpoint
CREATE INDEX "subscriptions_sub_account_idx" ON "subscriptions" USING btree ("sub_account_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "subscriptions_contact_idx" ON "subscriptions" USING btree ("contact_id");--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_subscription_fk" FOREIGN KEY ("subscription_id","sub_account_id") REFERENCES "public"."subscriptions"("id","sub_account_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "orders_subscription_idx" ON "orders" USING btree ("subscription_id");--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_billing_check" CHECK (("products"."billing" = 'one_time' and "products"."billing_interval" is null and "products"."billing_interval_count" is null and "products"."instalment_count" is null)
        or ("products"."billing" = 'subscription' and "products"."billing_interval" is not null and "products"."billing_interval_count" is not null and "products"."billing_interval" in ('week', 'month', 'year') and "products"."billing_interval_count" between 1 and 12 and "products"."instalment_count" is null)
        or ("products"."billing" = 'instalments' and "products"."billing_interval" is not null and "products"."billing_interval_count" is not null and "products"."instalment_count" is not null and "products"."billing_interval" in ('week', 'month', 'year') and "products"."billing_interval_count" between 1 and 12 and "products"."instalment_count" between 2 and 60));