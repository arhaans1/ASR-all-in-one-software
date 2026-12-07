CREATE TABLE "social_feed_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"feed_id" uuid NOT NULL,
	"guid" text NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"link" text,
	"published_at" timestamp with time zone,
	"status" text NOT NULL,
	"post_id" uuid,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "social_feed_items_feed_guid_key" UNIQUE("feed_id","guid"),
	CONSTRAINT "social_feed_items_status_check" CHECK ("social_feed_items"."status" in ('seen', 'posted', 'skipped')),
	CONSTRAINT "social_feed_items_text_check" CHECK (char_length("social_feed_items"."guid") between 1 and 500 and char_length("social_feed_items"."title") <= 500 and ("social_feed_items"."link" is null or ("social_feed_items"."link" ~ '^https?://' and length("social_feed_items"."link") <= 2000)) and ("social_feed_items"."note" is null or char_length("social_feed_items"."note") <= 300))
);
--> statement-breakpoint
CREATE TABLE "social_feeds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"name" text NOT NULL,
	"url" text NOT NULL,
	"account_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"action" text DEFAULT 'draft' NOT NULL,
	"post_at" text,
	"template" text DEFAULT '{{title}}

{{link}}' NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_by" uuid,
	"next_check_at" timestamp with time zone DEFAULT now() NOT NULL,
	"checked_at" timestamp with time zone,
	"last_error" text,
	"posts_made" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "social_feeds_id_sub_account_key" UNIQUE("id","sub_account_id"),
	CONSTRAINT "social_feeds_url_key" UNIQUE("sub_account_id","url"),
	CONSTRAINT "social_feeds_name_check" CHECK (char_length("social_feeds"."name") between 1 and 100),
	CONSTRAINT "social_feeds_url_check" CHECK ("social_feeds"."url" ~ '^https://' and length("social_feeds"."url") <= 1000),
	CONSTRAINT "social_feeds_accounts_check" CHECK (cardinality("social_feeds"."account_ids") <= 30),
	CONSTRAINT "social_feeds_action_check" CHECK ("social_feeds"."action" in ('draft', 'approval', 'schedule')),
	CONSTRAINT "social_feeds_post_at_check" CHECK ("social_feeds"."post_at" is null or "social_feeds"."post_at" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
	CONSTRAINT "social_feeds_template_check" CHECK (char_length("social_feeds"."template") between 1 and 2000),
	CONSTRAINT "social_feeds_error_check" CHECK ("social_feeds"."last_error" is null or char_length("social_feeds"."last_error") <= 500)
);
--> statement-breakpoint
ALTER TABLE "social_feed_items" ADD CONSTRAINT "social_feed_items_post_id_social_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."social_posts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_feed_items" ADD CONSTRAINT "social_feed_items_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_feed_items" ADD CONSTRAINT "social_feed_items_feed_fk" FOREIGN KEY ("feed_id","sub_account_id") REFERENCES "public"."social_feeds"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_feeds" ADD CONSTRAINT "social_feeds_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_feeds" ADD CONSTRAINT "social_feeds_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "social_feed_items_feed_idx" ON "social_feed_items" USING btree ("feed_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "social_feed_items_post_idx" ON "social_feed_items" USING btree ("post_id") WHERE "social_feed_items"."post_id" is not null;--> statement-breakpoint
CREATE INDEX "social_feeds_due_idx" ON "social_feeds" USING btree ("next_check_at") WHERE "social_feeds"."active";