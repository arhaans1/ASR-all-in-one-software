CREATE TABLE "community_pending_posts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"community_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"author_contact_id" uuid NOT NULL,
	"title" text,
	"body" text NOT NULL,
	"image_url" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_pending_posts_body_check" CHECK (char_length("community_pending_posts"."body") <= 10000),
	CONSTRAINT "community_pending_posts_title_check" CHECK ("community_pending_posts"."title" is null or char_length("community_pending_posts"."title") <= 200),
	CONSTRAINT "community_pending_posts_image_check" CHECK ("community_pending_posts"."image_url" is null or ("community_pending_posts"."image_url" ~ '^https://[^[:space:]"<>]+$' and length("community_pending_posts"."image_url") <= 1000))
);
--> statement-breakpoint
ALTER TABLE "communities" ADD COLUMN "post_approval" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "community_pending_posts" ADD CONSTRAINT "community_pending_posts_author_contact_id_contacts_id_fk" FOREIGN KEY ("author_contact_id") REFERENCES "public"."contacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_pending_posts" ADD CONSTRAINT "community_pending_posts_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_pending_posts" ADD CONSTRAINT "community_pending_posts_channel_fk" FOREIGN KEY ("channel_id","community_id") REFERENCES "public"."community_channels"("id","community_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_pending_posts" ADD CONSTRAINT "community_pending_posts_community_fk" FOREIGN KEY ("community_id","sub_account_id") REFERENCES "public"."communities"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "community_pending_posts_community_idx" ON "community_pending_posts" USING btree ("community_id","created_at");--> statement-breakpoint
CREATE INDEX "community_pending_posts_author_idx" ON "community_pending_posts" USING btree ("author_contact_id");