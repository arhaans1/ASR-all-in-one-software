-- When a recurring payment fails (docs/PAYMENTS.md): access paused until it is paid, and each failed charge recorded.
CREATE TABLE "subscription_payment_failures" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"subscription_id" uuid NOT NULL,
	"contact_id" uuid,
	"provider" text NOT NULL,
	"provider_ref" text NOT NULL,
	"amount" integer NOT NULL,
	"currency" text DEFAULT 'INR' NOT NULL,
	"reason" text,
	"failed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	"emailed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "subscription_payment_failures_ref_key" UNIQUE("subscription_id","provider_ref"),
	CONSTRAINT "subscription_payment_failures_amount_check" CHECK ("subscription_payment_failures"."amount" >= 0),
	CONSTRAINT "subscription_payment_failures_reason_check" CHECK ("subscription_payment_failures"."reason" is null or length("subscription_payment_failures"."reason") <= 500),
	CONSTRAINT "subscription_payment_failures_ref_check" CHECK (length("subscription_payment_failures"."provider_ref") between 1 and 200)
);
--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "access_paused_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "pay_url" text;--> statement-breakpoint
ALTER TABLE "course_enrollments" ADD COLUMN "paused_subscription_id" uuid;--> statement-breakpoint
ALTER TABLE "community_members" ADD COLUMN "paused_subscription_id" uuid;--> statement-breakpoint
ALTER TABLE "subscription_payment_failures" ADD CONSTRAINT "subscription_payment_failures_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_payment_failures" ADD CONSTRAINT "subscription_payment_failures_subscription_fk" FOREIGN KEY ("subscription_id","sub_account_id") REFERENCES "public"."subscriptions"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "subscription_payment_failures_sub_account_idx" ON "subscription_payment_failures" USING btree ("sub_account_id","failed_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "subscription_payment_failures_contact_idx" ON "subscription_payment_failures" USING btree ("contact_id");--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_pay_url_check" CHECK ("subscriptions"."pay_url" is null or ("subscriptions"."pay_url" like 'https://%' and length("subscriptions"."pay_url") <= 2000));