CREATE TABLE "community_feed_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"portal_id" uuid DEFAULT null NOT NULL,
	"member_polls" boolean DEFAULT true NOT NULL,
	"blocked_words" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_feed_settings_portal_key" UNIQUE("portal_id"),
	CONSTRAINT "community_feed_settings_words_check" CHECK (cardinality("community_feed_settings"."blocked_words") <= 200)
);
--> statement-breakpoint
CREATE TABLE "community_hidden_posts" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"post_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_hidden_posts_pkey" PRIMARY KEY("post_id","contact_id")
);
--> statement-breakpoint
CREATE TABLE "community_moderation_hides" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"post_id" uuid,
	"comment_id" uuid,
	"hidden_by_user_id" uuid,
	"hidden_by_contact_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_moderation_hides_target_check" CHECK (num_nonnulls("community_moderation_hides"."post_id", "community_moderation_hides"."comment_id") = 1)
);
--> statement-breakpoint
CREATE TABLE "community_pending_post_extras" (
	"pending_id" uuid PRIMARY KEY NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"extras" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "community_poll_choices" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"post_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"choice" smallint NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_poll_choices_pkey" PRIMARY KEY("post_id","contact_id","choice"),
	CONSTRAINT "community_poll_choices_choice_check" CHECK ("community_poll_choices"."choice" between 0 and 5)
);
--> statement-breakpoint
CREATE TABLE "community_poll_settings" (
	"post_id" uuid PRIMARY KEY NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"multiple" boolean DEFAULT false NOT NULL,
	"closes_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "community_post_links" (
	"post_id" uuid PRIMARY KEY NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"url" text NOT NULL,
	"title" text,
	"description" text,
	"image_url" text,
	"site_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_post_links_url_check" CHECK ("community_post_links"."url" ~ '^https?://[^[:space:]"<>]+$' and length("community_post_links"."url") <= 2000),
	CONSTRAINT "community_post_links_title_check" CHECK ("community_post_links"."title" is null or char_length("community_post_links"."title") <= 300),
	CONSTRAINT "community_post_links_description_check" CHECK ("community_post_links"."description" is null or char_length("community_post_links"."description") <= 600),
	CONSTRAINT "community_post_links_image_check" CHECK ("community_post_links"."image_url" is null or ("community_post_links"."image_url" ~ '^https://[^[:space:]"<>]+$' and length("community_post_links"."image_url") <= 1000)),
	CONSTRAINT "community_post_links_site_check" CHECK ("community_post_links"."site_name" is null or char_length("community_post_links"."site_name") <= 100)
);
--> statement-breakpoint
CREATE TABLE "community_post_media" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"post_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"url" text NOT NULL,
	"name" text,
	"size_bytes" integer,
	"mime" text,
	"width" integer,
	"height" integer,
	"position" smallint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_post_media_kind_check" CHECK ("community_post_media"."kind" in ('image', 'file', 'audio')),
	CONSTRAINT "community_post_media_url_check" CHECK (("community_post_media"."kind" = 'image' and "community_post_media"."url" ~ '^https://[^[:space:]"<>]+$' and length("community_post_media"."url") <= 1000)
        or ("community_post_media"."kind" <> 'image' and "community_post_media"."url" ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[0-9a-f-]{36}\.[a-z0-9]{1,5}$')),
	CONSTRAINT "community_post_media_name_check" CHECK ("community_post_media"."name" is null or char_length("community_post_media"."name") between 1 and 200),
	CONSTRAINT "community_post_media_size_check" CHECK ("community_post_media"."size_bytes" is null or "community_post_media"."size_bytes" between 1 and 26214400),
	CONSTRAINT "community_post_media_position_check" CHECK ("community_post_media"."position" between 0 and 20)
);
--> statement-breakpoint
CREATE TABLE "community_post_stats" (
	"post_id" uuid PRIMARY KEY NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"view_count" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_post_stats_views_check" CHECK ("community_post_stats"."view_count" >= 0)
);
--> statement-breakpoint
CREATE TABLE "community_post_tags" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"post_id" uuid NOT NULL,
	"tag_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_post_tags_pkey" PRIMARY KEY("post_id","tag_id")
);
--> statement-breakpoint
CREATE TABLE "community_reactions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"post_id" uuid,
	"comment_id" uuid,
	"contact_id" uuid NOT NULL,
	"emoji" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_reactions_target_check" CHECK (num_nonnulls("community_reactions"."post_id", "community_reactions"."comment_id") = 1),
	CONSTRAINT "community_reactions_emoji_check" CHECK ("community_reactions"."emoji" in ('like', 'love', 'celebrate', 'laugh', 'insightful', 'support'))
);
--> statement-breakpoint
CREATE TABLE "community_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"portal_id" uuid DEFAULT null NOT NULL,
	"reporter_contact_id" uuid NOT NULL,
	"target_type" text NOT NULL,
	"post_id" uuid,
	"comment_id" uuid,
	"member_contact_id" uuid,
	"reason" text NOT NULL,
	"note" text,
	"status" text DEFAULT 'open' NOT NULL,
	"resolved_by_user_id" uuid,
	"resolved_by_contact_id" uuid,
	"resolved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_reports_target_check" CHECK (("community_reports"."target_type" = 'post' and "community_reports"."post_id" is not null and num_nonnulls("community_reports"."comment_id", "community_reports"."member_contact_id") = 0)
        or ("community_reports"."target_type" = 'comment' and "community_reports"."comment_id" is not null and num_nonnulls("community_reports"."post_id", "community_reports"."member_contact_id") = 0)
        or ("community_reports"."target_type" = 'member' and "community_reports"."member_contact_id" is not null and num_nonnulls("community_reports"."post_id", "community_reports"."comment_id") = 0)),
	CONSTRAINT "community_reports_reason_check" CHECK ("community_reports"."reason" in ('spam', 'harassment', 'inappropriate', 'other')),
	CONSTRAINT "community_reports_note_check" CHECK ("community_reports"."note" is null or char_length("community_reports"."note") <= 500),
	CONSTRAINT "community_reports_status_check" CHECK ("community_reports"."status" in ('open', 'resolved', 'dismissed'))
);
--> statement-breakpoint
CREATE TABLE "community_saved_posts" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"post_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_saved_posts_pkey" PRIMARY KEY("post_id","contact_id")
);
--> statement-breakpoint
CREATE TABLE "community_tags" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"portal_id" uuid DEFAULT null NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"color" text DEFAULT 'primary' NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_tags_id_sub_account_key" UNIQUE("id","sub_account_id"),
	CONSTRAINT "community_tags_slug_key" UNIQUE("portal_id","slug"),
	CONSTRAINT "community_tags_name_check" CHECK (char_length(btrim("community_tags"."name")) between 1 and 40),
	CONSTRAINT "community_tags_slug_check" CHECK ("community_tags"."slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length("community_tags"."slug") <= 40),
	CONSTRAINT "community_tags_color_check" CHECK ("community_tags"."color" in ('primary', 'secondary', 'success', 'warning', 'danger', 'link', 'muted')),
	CONSTRAINT "community_tags_position_check" CHECK ("community_tags"."position" between 0 and 1000)
);
--> statement-breakpoint
ALTER TABLE "community_feed_settings" ADD CONSTRAINT "community_feed_settings_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_feed_settings" ADD CONSTRAINT "community_feed_settings_portal_fk" FOREIGN KEY ("portal_id","sub_account_id") REFERENCES "public"."portals"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_hidden_posts" ADD CONSTRAINT "community_hidden_posts_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_hidden_posts" ADD CONSTRAINT "community_hidden_posts_post_fk" FOREIGN KEY ("post_id","sub_account_id") REFERENCES "public"."community_posts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_hidden_posts" ADD CONSTRAINT "community_hidden_posts_contact_fk" FOREIGN KEY ("contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_moderation_hides" ADD CONSTRAINT "community_moderation_hides_hidden_by_user_id_profiles_id_fk" FOREIGN KEY ("hidden_by_user_id") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_moderation_hides" ADD CONSTRAINT "community_moderation_hides_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_moderation_hides" ADD CONSTRAINT "community_moderation_hides_post_fk" FOREIGN KEY ("post_id","sub_account_id") REFERENCES "public"."community_posts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_moderation_hides" ADD CONSTRAINT "community_moderation_hides_comment_fk" FOREIGN KEY ("comment_id","sub_account_id") REFERENCES "public"."community_comments"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_moderation_hides" ADD CONSTRAINT "community_moderation_hides_contact_fk" FOREIGN KEY ("hidden_by_contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_pending_post_extras" ADD CONSTRAINT "community_pending_post_extras_pending_id_community_pending_posts_id_fk" FOREIGN KEY ("pending_id") REFERENCES "public"."community_pending_posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_pending_post_extras" ADD CONSTRAINT "community_pending_post_extras_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_poll_choices" ADD CONSTRAINT "community_poll_choices_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_poll_choices" ADD CONSTRAINT "community_poll_choices_post_fk" FOREIGN KEY ("post_id","sub_account_id") REFERENCES "public"."community_posts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_poll_choices" ADD CONSTRAINT "community_poll_choices_contact_fk" FOREIGN KEY ("contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_poll_settings" ADD CONSTRAINT "community_poll_settings_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_poll_settings" ADD CONSTRAINT "community_poll_settings_post_fk" FOREIGN KEY ("post_id","sub_account_id") REFERENCES "public"."community_posts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_post_links" ADD CONSTRAINT "community_post_links_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_post_links" ADD CONSTRAINT "community_post_links_post_fk" FOREIGN KEY ("post_id","sub_account_id") REFERENCES "public"."community_posts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_post_media" ADD CONSTRAINT "community_post_media_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_post_media" ADD CONSTRAINT "community_post_media_post_fk" FOREIGN KEY ("post_id","sub_account_id") REFERENCES "public"."community_posts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_post_stats" ADD CONSTRAINT "community_post_stats_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_post_stats" ADD CONSTRAINT "community_post_stats_post_fk" FOREIGN KEY ("post_id","sub_account_id") REFERENCES "public"."community_posts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_post_tags" ADD CONSTRAINT "community_post_tags_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_post_tags" ADD CONSTRAINT "community_post_tags_post_fk" FOREIGN KEY ("post_id","sub_account_id") REFERENCES "public"."community_posts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_post_tags" ADD CONSTRAINT "community_post_tags_tag_fk" FOREIGN KEY ("tag_id","sub_account_id") REFERENCES "public"."community_tags"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_reactions" ADD CONSTRAINT "community_reactions_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_reactions" ADD CONSTRAINT "community_reactions_post_fk" FOREIGN KEY ("post_id","sub_account_id") REFERENCES "public"."community_posts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_reactions" ADD CONSTRAINT "community_reactions_comment_fk" FOREIGN KEY ("comment_id","sub_account_id") REFERENCES "public"."community_comments"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_reactions" ADD CONSTRAINT "community_reactions_contact_fk" FOREIGN KEY ("contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_reports" ADD CONSTRAINT "community_reports_resolved_by_user_id_profiles_id_fk" FOREIGN KEY ("resolved_by_user_id") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_reports" ADD CONSTRAINT "community_reports_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_reports" ADD CONSTRAINT "community_reports_portal_fk" FOREIGN KEY ("portal_id","sub_account_id") REFERENCES "public"."portals"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_reports" ADD CONSTRAINT "community_reports_reporter_fk" FOREIGN KEY ("reporter_contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_reports" ADD CONSTRAINT "community_reports_post_fk" FOREIGN KEY ("post_id","sub_account_id") REFERENCES "public"."community_posts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_reports" ADD CONSTRAINT "community_reports_comment_fk" FOREIGN KEY ("comment_id","sub_account_id") REFERENCES "public"."community_comments"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_reports" ADD CONSTRAINT "community_reports_member_fk" FOREIGN KEY ("member_contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_reports" ADD CONSTRAINT "community_reports_resolver_fk" FOREIGN KEY ("resolved_by_contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_saved_posts" ADD CONSTRAINT "community_saved_posts_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_saved_posts" ADD CONSTRAINT "community_saved_posts_post_fk" FOREIGN KEY ("post_id","sub_account_id") REFERENCES "public"."community_posts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_saved_posts" ADD CONSTRAINT "community_saved_posts_contact_fk" FOREIGN KEY ("contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_tags" ADD CONSTRAINT "community_tags_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_tags" ADD CONSTRAINT "community_tags_portal_fk" FOREIGN KEY ("portal_id","sub_account_id") REFERENCES "public"."portals"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "community_hidden_posts_contact_idx" ON "community_hidden_posts" USING btree ("contact_id");--> statement-breakpoint
CREATE UNIQUE INDEX "community_moderation_hides_post_key" ON "community_moderation_hides" USING btree ("post_id") WHERE "community_moderation_hides"."post_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "community_moderation_hides_comment_key" ON "community_moderation_hides" USING btree ("comment_id") WHERE "community_moderation_hides"."comment_id" is not null;--> statement-breakpoint
CREATE INDEX "community_post_media_post_idx" ON "community_post_media" USING btree ("post_id","position");--> statement-breakpoint
CREATE INDEX "community_post_tags_tag_idx" ON "community_post_tags" USING btree ("tag_id");--> statement-breakpoint
CREATE UNIQUE INDEX "community_reactions_post_key" ON "community_reactions" USING btree ("post_id","contact_id") WHERE "community_reactions"."post_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "community_reactions_comment_key" ON "community_reactions" USING btree ("comment_id","contact_id") WHERE "community_reactions"."comment_id" is not null;--> statement-breakpoint
CREATE INDEX "community_reactions_contact_idx" ON "community_reactions" USING btree ("contact_id");--> statement-breakpoint
CREATE UNIQUE INDEX "community_reports_open_key" ON "community_reports" USING btree ("reporter_contact_id","target_type",coalesce("post_id", "comment_id", "member_contact_id")) WHERE "community_reports"."status" = 'open';--> statement-breakpoint
CREATE INDEX "community_reports_portal_idx" ON "community_reports" USING btree ("portal_id","status","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "community_saved_posts_contact_idx" ON "community_saved_posts" USING btree ("contact_id","created_at" DESC NULLS LAST);