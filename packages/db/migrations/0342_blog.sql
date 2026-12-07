CREATE TABLE "blog_posts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"title" text NOT NULL,
	"slug" text NOT NULL,
	"excerpt" text DEFAULT '' NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"cover_image_url" text,
	"author_name" text DEFAULT '' NOT NULL,
	"categories" text[] DEFAULT '{}'::text[] NOT NULL,
	"seo_title" text DEFAULT '' NOT NULL,
	"seo_description" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"published_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "blog_posts_slug_key" UNIQUE("sub_account_id","slug"),
	CONSTRAINT "blog_posts_title_check" CHECK (length(btrim("blog_posts"."title")) between 1 and 200),
	CONSTRAINT "blog_posts_slug_check" CHECK ("blog_posts"."slug" ~ '^[a-z0-9]([a-z0-9-]{0,98}[a-z0-9])?$'),
	CONSTRAINT "blog_posts_excerpt_check" CHECK (length("blog_posts"."excerpt") <= 500),
	CONSTRAINT "blog_posts_body_check" CHECK (length("blog_posts"."body") <= 200000),
	CONSTRAINT "blog_posts_cover_check" CHECK ("blog_posts"."cover_image_url" is null or ("blog_posts"."cover_image_url" ~ '^https://' and length("blog_posts"."cover_image_url") <= 2000)),
	CONSTRAINT "blog_posts_author_check" CHECK (length("blog_posts"."author_name") <= 120),
	CONSTRAINT "blog_posts_categories_check" CHECK (cardinality("blog_posts"."categories") <= 10 and pg_column_size("blog_posts"."categories") <= 1024),
	CONSTRAINT "blog_posts_seo_check" CHECK (length("blog_posts"."seo_title") <= 200 and length("blog_posts"."seo_description") <= 500),
	CONSTRAINT "blog_posts_status_check" CHECK ("blog_posts"."status" in ('draft', 'published')),
	CONSTRAINT "blog_posts_published_check" CHECK ("blog_posts"."status" = 'draft' or "blog_posts"."published_at" is not null)
);
--> statement-breakpoint
ALTER TABLE "blog_posts" ADD CONSTRAINT "blog_posts_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "blog_posts" ADD CONSTRAINT "blog_posts_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "blog_posts_live_idx" ON "blog_posts" USING btree ("sub_account_id","status","published_at");