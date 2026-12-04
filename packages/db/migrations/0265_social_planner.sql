CREATE TABLE "social_accounts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"platform" text NOT NULL,
	"external_id" text NOT NULL,
	"page_id" text NOT NULL,
	"name" text NOT NULL,
	"username" text,
	"picture_url" text,
	"encrypted_token" text NOT NULL,
	"status" text DEFAULT 'connected' NOT NULL,
	"last_error" text,
	"connected_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "social_accounts_external_key" UNIQUE("sub_account_id","platform","external_id"),
	CONSTRAINT "social_accounts_id_sub_account_key" UNIQUE("id","sub_account_id"),
	CONSTRAINT "social_accounts_platform_check" CHECK ("social_accounts"."platform" in ('facebook', 'instagram')),
	CONSTRAINT "social_accounts_status_check" CHECK ("social_accounts"."status" in ('connected', 'error')),
	CONSTRAINT "social_accounts_ids_check" CHECK ("social_accounts"."external_id" ~ '^[0-9]{1,30}$' and "social_accounts"."page_id" ~ '^[0-9]{1,30}$'),
	CONSTRAINT "social_accounts_name_check" CHECK (char_length("social_accounts"."name") between 1 and 200 and ("social_accounts"."username" is null or char_length("social_accounts"."username") <= 100)),
	CONSTRAINT "social_accounts_picture_check" CHECK ("social_accounts"."picture_url" is null or ("social_accounts"."picture_url" ~ '^https://' and length("social_accounts"."picture_url") <= 2000)),
	CONSTRAINT "social_accounts_error_check" CHECK ("social_accounts"."last_error" is null or char_length("social_accounts"."last_error") <= 500)
);
--> statement-breakpoint
CREATE TABLE "social_post_targets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"post_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"body_override" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" smallint DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone,
	"locked_until" timestamp with time zone,
	"last_error" text,
	"state" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"external_id" text,
	"permalink" text,
	"comment_status" text,
	"posted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "social_post_targets_post_account_key" UNIQUE("post_id","account_id"),
	CONSTRAINT "social_post_targets_status_check" CHECK ("social_post_targets"."status" in ('pending', 'publishing', 'posted', 'failed')),
	CONSTRAINT "social_post_targets_comment_check" CHECK ("social_post_targets"."comment_status" is null or "social_post_targets"."comment_status" in ('posted', 'failed')),
	CONSTRAINT "social_post_targets_body_check" CHECK ("social_post_targets"."body_override" is null or char_length("social_post_targets"."body_override") <= 5000),
	CONSTRAINT "social_post_targets_error_check" CHECK ("social_post_targets"."last_error" is null or char_length("social_post_targets"."last_error") <= 500),
	CONSTRAINT "social_post_targets_attempts_check" CHECK ("social_post_targets"."attempts" between 0 and 50)
);
--> statement-breakpoint
CREATE TABLE "social_posts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"media" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"format" text DEFAULT 'post' NOT NULL,
	"first_comment" text,
	"scheduled_at" timestamp with time zone,
	"approval_status" text DEFAULT 'none' NOT NULL,
	"approval_note" text,
	"approval_requested_at" timestamp with time zone,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"published_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "social_posts_id_sub_account_key" UNIQUE("id","sub_account_id"),
	CONSTRAINT "social_posts_status_check" CHECK ("social_posts"."status" in ('draft', 'pending_approval', 'scheduled', 'publishing', 'posted', 'partial', 'failed')),
	CONSTRAINT "social_posts_approval_check" CHECK ("social_posts"."approval_status" in ('none', 'pending', 'approved', 'rejected', 'overridden')),
	CONSTRAINT "social_posts_format_check" CHECK ("social_posts"."format" in ('post', 'reel')),
	CONSTRAINT "social_posts_body_check" CHECK (char_length("social_posts"."body") <= 5000),
	CONSTRAINT "social_posts_comment_check" CHECK ("social_posts"."first_comment" is null or char_length("social_posts"."first_comment") <= 2200),
	CONSTRAINT "social_posts_note_check" CHECK ("social_posts"."approval_note" is null or char_length("social_posts"."approval_note") <= 1000),
	CONSTRAINT "social_posts_media_check" CHECK (jsonb_typeof("social_posts"."media") = 'array' and jsonb_array_length("social_posts"."media") <= 10),
	CONSTRAINT "social_posts_scheduled_check" CHECK ("social_posts"."status" in ('draft', 'pending_approval') or "social_posts"."scheduled_at" is not null)
);
--> statement-breakpoint
CREATE TABLE "social_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"require_approval" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "social_settings_sub_account_key" UNIQUE("sub_account_id")
);
--> statement-breakpoint
ALTER TABLE "media_assets" DROP CONSTRAINT "media_assets_folder_check";--> statement-breakpoint
ALTER TABLE "media_assets" DROP CONSTRAINT "media_assets_mime_check";--> statement-breakpoint
ALTER TABLE "team_notifications" DROP CONSTRAINT "team_notifications_kind_check";--> statement-breakpoint
ALTER TABLE "social_accounts" ADD CONSTRAINT "social_accounts_connected_by_profiles_id_fk" FOREIGN KEY ("connected_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_accounts" ADD CONSTRAINT "social_accounts_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_post_targets" ADD CONSTRAINT "social_post_targets_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_post_targets" ADD CONSTRAINT "social_post_targets_post_fk" FOREIGN KEY ("post_id","sub_account_id") REFERENCES "public"."social_posts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_post_targets" ADD CONSTRAINT "social_post_targets_account_fk" FOREIGN KEY ("account_id","sub_account_id") REFERENCES "public"."social_accounts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_posts" ADD CONSTRAINT "social_posts_approved_by_profiles_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_posts" ADD CONSTRAINT "social_posts_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_posts" ADD CONSTRAINT "social_posts_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_settings" ADD CONSTRAINT "social_settings_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "social_post_targets_due_idx" ON "social_post_targets" USING btree ("next_attempt_at") WHERE "social_post_targets"."status" in ('pending', 'publishing');--> statement-breakpoint
CREATE INDEX "social_post_targets_account_idx" ON "social_post_targets" USING btree ("account_id","posted_at");--> statement-breakpoint
CREATE INDEX "social_posts_calendar_idx" ON "social_posts" USING btree ("sub_account_id","scheduled_at");--> statement-breakpoint
CREATE INDEX "social_posts_due_idx" ON "social_posts" USING btree ("scheduled_at") WHERE "social_posts"."status" in ('scheduled', 'publishing');--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_folder_check" CHECK ("media_assets"."folder" in ('brand', 'product_boxes', 'lms_banners', 'image_ads', 'testimonials', 'emails', 'social', 'other'));--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_mime_check" CHECK ("media_assets"."mime" in ('image/png', 'image/jpeg', 'image/webp', 'image/gif', 'video/mp4', 'video/quicktime'));--> statement-breakpoint
ALTER TABLE "team_notifications" ADD CONSTRAINT "team_notifications_kind_check" CHECK ("team_notifications"."kind" in ('whatsapp_qr_unlinked', 'social_post_failed', 'social_approval_requested', 'social_approval_decided'));