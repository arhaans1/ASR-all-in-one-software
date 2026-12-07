CREATE TABLE "community_scheduled_posts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"community_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"author_user_id" uuid NOT NULL,
	"title" text,
	"body" text NOT NULL,
	"image_url" text,
	"poll_options" text[],
	"publish_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_scheduled_posts_body_check" CHECK (char_length("community_scheduled_posts"."body") between 1 and 10000),
	CONSTRAINT "community_scheduled_posts_title_check" CHECK ("community_scheduled_posts"."title" is null or char_length("community_scheduled_posts"."title") <= 200),
	CONSTRAINT "community_scheduled_posts_image_check" CHECK ("community_scheduled_posts"."image_url" is null or ("community_scheduled_posts"."image_url" ~ '^https://[^[:space:]"<>]+$' and length("community_scheduled_posts"."image_url") <= 1000)),
	CONSTRAINT "community_scheduled_posts_poll_check" CHECK ("community_scheduled_posts"."poll_options" is null or cardinality("community_scheduled_posts"."poll_options") between 2 and 6)
);
--> statement-breakpoint
ALTER TABLE "community_scheduled_posts" ADD CONSTRAINT "community_scheduled_posts_author_user_id_profiles_id_fk" FOREIGN KEY ("author_user_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_scheduled_posts" ADD CONSTRAINT "community_scheduled_posts_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_scheduled_posts" ADD CONSTRAINT "community_scheduled_posts_channel_fk" FOREIGN KEY ("channel_id","community_id") REFERENCES "public"."community_channels"("id","community_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "community_scheduled_posts_due_idx" ON "community_scheduled_posts" USING btree ("publish_at");--> statement-breakpoint
CREATE INDEX "community_scheduled_posts_community_idx" ON "community_scheduled_posts" USING btree ("community_id","publish_at");