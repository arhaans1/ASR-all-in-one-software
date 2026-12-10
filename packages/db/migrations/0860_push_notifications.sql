CREATE TABLE "push_state" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"messages_until" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "push_state_one_row" CHECK ("push_state"."id" = 1)
);
--> statement-breakpoint
CREATE TABLE "push_subscriptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"endpoint" text NOT NULL,
	"p256dh" text NOT NULL,
	"auth" text NOT NULL,
	"label" text DEFAULT 'This device' NOT NULL,
	"failures" integer DEFAULT 0 NOT NULL,
	"last_sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "push_subscriptions_endpoint_unique" UNIQUE("endpoint"),
	CONSTRAINT "push_subscriptions_endpoint_check" CHECK ("push_subscriptions"."endpoint" like 'https://%' and length("push_subscriptions"."endpoint") <= 1000),
	CONSTRAINT "push_subscriptions_keys_check" CHECK (length("push_subscriptions"."p256dh") between 80 and 100 and length("push_subscriptions"."auth") between 16 and 32),
	CONSTRAINT "push_subscriptions_label_check" CHECK (length("push_subscriptions"."label") between 1 and 80)
);
--> statement-breakpoint
ALTER TABLE "team_notifications" ADD COLUMN "pushed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_user_id_profiles_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "push_subscriptions_user_idx" ON "push_subscriptions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "team_notifications_push_idx" ON "team_notifications" USING btree ("created_at") WHERE "team_notifications"."pushed_at" is null;