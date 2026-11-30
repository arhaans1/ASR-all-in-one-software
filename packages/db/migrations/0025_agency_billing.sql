CREATE TABLE "agency_subscriptions" (
	"agency_id" uuid PRIMARY KEY NOT NULL,
	"provider" text NOT NULL,
	"plan" text NOT NULL,
	"provider_subscription_id" text NOT NULL,
	"status" text NOT NULL,
	"current_period_end" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agency_subscriptions_provider_ref_key" UNIQUE("provider","provider_subscription_id"),
	CONSTRAINT "agency_subscriptions_provider_check" CHECK ("agency_subscriptions"."provider" in ('razorpay', 'stripe')),
	CONSTRAINT "agency_subscriptions_plan_check" CHECK ("agency_subscriptions"."plan" in ('starter', 'pro')),
	CONSTRAINT "agency_subscriptions_status_check" CHECK ("agency_subscriptions"."status" in ('pending', 'active', 'past_due', 'cancelled'))
);
--> statement-breakpoint
ALTER TABLE "agency_subscriptions" ADD CONSTRAINT "agency_subscriptions_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;