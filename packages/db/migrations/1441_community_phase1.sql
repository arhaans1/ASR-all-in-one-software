CREATE TABLE "community_channel_mutes" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_channel_mutes_pkey" PRIMARY KEY("contact_id","channel_id")
);
--> statement-breakpoint
CREATE TABLE "community_channel_reads" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"channel_id" uuid NOT NULL,
	"last_read_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_channel_reads_pkey" PRIMARY KEY("contact_id","channel_id")
);
--> statement-breakpoint
CREATE TABLE "community_member_tiers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"portal_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"tier_id" uuid NOT NULL,
	"source" text DEFAULT 'manual' NOT NULL,
	"order_id" uuid,
	"subscription_id" uuid,
	"status" text DEFAULT 'active' NOT NULL,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	"granted_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_member_tiers_source_check" CHECK ("community_member_tiers"."source" in ('payment', 'manual', 'automation', 'subscription')),
	CONSTRAINT "community_member_tiers_status_check" CHECK ("community_member_tiers"."status" in ('active', 'revoked'))
);
--> statement-breakpoint
CREATE TABLE "community_tier_courses" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"tier_id" uuid NOT NULL,
	"course_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_tier_courses_pkey" PRIMARY KEY("tier_id","course_id")
);
--> statement-breakpoint
CREATE TABLE "community_tier_groups" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"tier_id" uuid NOT NULL,
	"community_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_tier_groups_pkey" PRIMARY KEY("tier_id","community_id")
);
--> statement-breakpoint
CREATE TABLE "community_tiers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"portal_id" uuid NOT NULL,
	"name" text NOT NULL,
	"rank" integer NOT NULL,
	"badge_label" text,
	"badge_color" text,
	"badge_icon" text,
	"badge_image_url" text,
	"description" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_tiers_id_sub_account_key" UNIQUE("id","sub_account_id"),
	CONSTRAINT "community_tiers_id_portal_key" UNIQUE("id","portal_id"),
	CONSTRAINT "community_tiers_name_check" CHECK (char_length(btrim("community_tiers"."name")) between 1 and 60),
	CONSTRAINT "community_tiers_rank_check" CHECK ("community_tiers"."rank" between 1 and 100),
	CONSTRAINT "community_tiers_badge_label_check" CHECK ("community_tiers"."badge_label" is null or char_length("community_tiers"."badge_label") <= 24),
	CONSTRAINT "community_tiers_badge_color_check" CHECK ("community_tiers"."badge_color" is null or "community_tiers"."badge_color" ~ '^#[0-9a-f]{6}$'),
	CONSTRAINT "community_tiers_badge_icon_check" CHECK ("community_tiers"."badge_icon" is null or char_length("community_tiers"."badge_icon") between 1 and 40),
	CONSTRAINT "community_tiers_badge_image_check" CHECK ("community_tiers"."badge_image_url" is null or ("community_tiers"."badge_image_url" ~ '^https://[^[:space:]"<>]+$' and length("community_tiers"."badge_image_url") <= 1000)),
	CONSTRAINT "community_tiers_description_check" CHECK ("community_tiers"."description" is null or char_length("community_tiers"."description") <= 500)
);
--> statement-breakpoint
CREATE TABLE "community_upgrade_pages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"portal_id" uuid NOT NULL,
	"community_id" uuid,
	"content" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"html" text,
	"css" text,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_upgrade_pages_content_check" CHECK (jsonb_typeof("community_upgrade_pages"."content") = 'object' and length("community_upgrade_pages"."content"::text) <= 100000),
	CONSTRAINT "community_upgrade_pages_html_check" CHECK ("community_upgrade_pages"."html" is null or length("community_upgrade_pages"."html") <= 100000),
	CONSTRAINT "community_upgrade_pages_css_check" CHECK ("community_upgrade_pages"."css" is null or length("community_upgrade_pages"."css") <= 50000)
);
--> statement-breakpoint
CREATE TABLE "portal_drafts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"portal_id" uuid NOT NULL,
	"key" text NOT NULL,
	"value" jsonb NOT NULL,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "portal_drafts_key" UNIQUE("portal_id","key"),
	CONSTRAINT "portal_drafts_key_check" CHECK ("portal_drafts"."key" ~ '^(theme|menu_tabs|sidebar_links|sidebar_promo|tiers|channels:[0-9a-f-]{36}|group:[0-9a-f-]{36}|upgrade:([0-9a-f-]{36}|default))$'),
	CONSTRAINT "portal_drafts_value_check" CHECK (length("portal_drafts"."value"::text) <= 200000)
);
--> statement-breakpoint
CREATE TABLE "portal_sidebar_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"portal_id" uuid NOT NULL,
	"label" text NOT NULL,
	"url" text NOT NULL,
	"icon" text,
	"position" integer DEFAULT 0 NOT NULL,
	"open_in_new_tab" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "portal_sidebar_links_label_check" CHECK (char_length(btrim("portal_sidebar_links"."label")) between 1 and 40),
	CONSTRAINT "portal_sidebar_links_url_check" CHECK (("portal_sidebar_links"."url" ~ '^https://[^[:space:]"<>]+$' or "portal_sidebar_links"."url" ~ '^/[A-Za-z0-9/_?=&.%-]*$') and length("portal_sidebar_links"."url") <= 1000),
	CONSTRAINT "portal_sidebar_links_icon_check" CHECK ("portal_sidebar_links"."icon" is null or char_length("portal_sidebar_links"."icon") between 1 and 40)
);
--> statement-breakpoint
CREATE TABLE "product_tier_access" (
	"product_id" uuid PRIMARY KEY NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"tier_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "portal_settings" ADD COLUMN "theme" jsonb;--> statement-breakpoint
ALTER TABLE "portal_settings" ADD COLUMN "menu_tabs" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "portal_settings" ADD COLUMN "sidebar_promo" jsonb;--> statement-breakpoint
ALTER TABLE "communities" ADD COLUMN "locked_visibility" text DEFAULT 'show' NOT NULL;--> statement-breakpoint
ALTER TABLE "community_channels" ADD COLUMN "description" text;--> statement-breakpoint
ALTER TABLE "community_channels" ADD COLUMN "icon" text;--> statement-breakpoint
ALTER TABLE "community_channels" ADD COLUMN "posting_rule" text DEFAULT 'all' NOT NULL;--> statement-breakpoint
ALTER TABLE "community_channels" ADD COLUMN "post_tier_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL;--> statement-breakpoint
ALTER TABLE "community_channels" ADD COLUMN "read_only" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "community_channels" ADD COLUMN "read_only_note" text;--> statement-breakpoint
ALTER TABLE "community_channels" ADD COLUMN "pinned_post_id" uuid;--> statement-breakpoint
ALTER TABLE "community_channel_mutes" ADD CONSTRAINT "community_channel_mutes_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_channel_mutes" ADD CONSTRAINT "community_channel_mutes_contact_fk" FOREIGN KEY ("contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_channel_mutes" ADD CONSTRAINT "community_channel_mutes_channel_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."community_channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_channel_reads" ADD CONSTRAINT "community_channel_reads_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_channel_reads" ADD CONSTRAINT "community_channel_reads_contact_fk" FOREIGN KEY ("contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_channel_reads" ADD CONSTRAINT "community_channel_reads_channel_fk" FOREIGN KEY ("channel_id") REFERENCES "public"."community_channels"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_member_tiers" ADD CONSTRAINT "community_member_tiers_granted_by_profiles_id_fk" FOREIGN KEY ("granted_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_member_tiers" ADD CONSTRAINT "community_member_tiers_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_member_tiers" ADD CONSTRAINT "community_member_tiers_tier_fk" FOREIGN KEY ("tier_id","portal_id") REFERENCES "public"."community_tiers"("id","portal_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_member_tiers" ADD CONSTRAINT "community_member_tiers_portal_fk" FOREIGN KEY ("portal_id","sub_account_id") REFERENCES "public"."portals"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_member_tiers" ADD CONSTRAINT "community_member_tiers_contact_fk" FOREIGN KEY ("contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_member_tiers" ADD CONSTRAINT "community_member_tiers_order_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_member_tiers" ADD CONSTRAINT "community_member_tiers_subscription_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."subscriptions"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_tier_courses" ADD CONSTRAINT "community_tier_courses_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_tier_courses" ADD CONSTRAINT "community_tier_courses_tier_fk" FOREIGN KEY ("tier_id","sub_account_id") REFERENCES "public"."community_tiers"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_tier_courses" ADD CONSTRAINT "community_tier_courses_course_fk" FOREIGN KEY ("course_id","sub_account_id") REFERENCES "public"."courses"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_tier_groups" ADD CONSTRAINT "community_tier_groups_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_tier_groups" ADD CONSTRAINT "community_tier_groups_tier_fk" FOREIGN KEY ("tier_id","sub_account_id") REFERENCES "public"."community_tiers"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_tier_groups" ADD CONSTRAINT "community_tier_groups_community_fk" FOREIGN KEY ("community_id","sub_account_id") REFERENCES "public"."communities"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_tiers" ADD CONSTRAINT "community_tiers_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_tiers" ADD CONSTRAINT "community_tiers_portal_fk" FOREIGN KEY ("portal_id","sub_account_id") REFERENCES "public"."portals"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_upgrade_pages" ADD CONSTRAINT "community_upgrade_pages_updated_by_profiles_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_upgrade_pages" ADD CONSTRAINT "community_upgrade_pages_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_upgrade_pages" ADD CONSTRAINT "community_upgrade_pages_portal_fk" FOREIGN KEY ("portal_id","sub_account_id") REFERENCES "public"."portals"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_upgrade_pages" ADD CONSTRAINT "community_upgrade_pages_community_fk" FOREIGN KEY ("community_id","sub_account_id") REFERENCES "public"."communities"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_drafts" ADD CONSTRAINT "portal_drafts_updated_by_profiles_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_drafts" ADD CONSTRAINT "portal_drafts_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_drafts" ADD CONSTRAINT "portal_drafts_portal_fk" FOREIGN KEY ("portal_id","sub_account_id") REFERENCES "public"."portals"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_sidebar_links" ADD CONSTRAINT "portal_sidebar_links_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_sidebar_links" ADD CONSTRAINT "portal_sidebar_links_portal_fk" FOREIGN KEY ("portal_id","sub_account_id") REFERENCES "public"."portals"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_tier_access" ADD CONSTRAINT "product_tier_access_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_tier_access" ADD CONSTRAINT "product_tier_access_product_fk" FOREIGN KEY ("product_id","sub_account_id") REFERENCES "public"."products"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "product_tier_access" ADD CONSTRAINT "product_tier_access_tier_fk" FOREIGN KEY ("tier_id","sub_account_id") REFERENCES "public"."community_tiers"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "community_channel_mutes_channel_idx" ON "community_channel_mutes" USING btree ("channel_id");--> statement-breakpoint
CREATE INDEX "community_channel_reads_channel_idx" ON "community_channel_reads" USING btree ("channel_id");--> statement-breakpoint
CREATE INDEX "community_member_tiers_contact_idx" ON "community_member_tiers" USING btree ("portal_id","contact_id");--> statement-breakpoint
CREATE INDEX "community_member_tiers_order_idx" ON "community_member_tiers" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "community_member_tiers_subscription_idx" ON "community_member_tiers" USING btree ("subscription_id");--> statement-breakpoint
CREATE INDEX "community_member_tiers_tier_idx" ON "community_member_tiers" USING btree ("tier_id");--> statement-breakpoint
CREATE INDEX "community_tier_courses_course_idx" ON "community_tier_courses" USING btree ("course_id");--> statement-breakpoint
CREATE INDEX "community_tier_groups_community_idx" ON "community_tier_groups" USING btree ("community_id");--> statement-breakpoint
CREATE INDEX "community_tiers_portal_idx" ON "community_tiers" USING btree ("portal_id");--> statement-breakpoint
CREATE UNIQUE INDEX "community_upgrade_pages_community_key" ON "community_upgrade_pages" USING btree ("community_id") WHERE community_id is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "community_upgrade_pages_portal_default_key" ON "community_upgrade_pages" USING btree ("portal_id") WHERE community_id is null;--> statement-breakpoint
CREATE INDEX "portal_sidebar_links_portal_idx" ON "portal_sidebar_links" USING btree ("portal_id","position");--> statement-breakpoint
CREATE INDEX "product_tier_access_tier_idx" ON "product_tier_access" USING btree ("tier_id");--> statement-breakpoint
ALTER TABLE "portal_settings" ADD CONSTRAINT "portal_settings_theme_shape_check" CHECK ("portal_settings"."theme" is null or jsonb_typeof("portal_settings"."theme") = 'object');--> statement-breakpoint
ALTER TABLE "portal_settings" ADD CONSTRAINT "portal_settings_menu_tabs_check" CHECK (jsonb_typeof("portal_settings"."menu_tabs") = 'array' and jsonb_array_length("portal_settings"."menu_tabs") <= 12);--> statement-breakpoint
ALTER TABLE "portal_settings" ADD CONSTRAINT "portal_settings_sidebar_promo_check" CHECK ("portal_settings"."sidebar_promo" is null or jsonb_typeof("portal_settings"."sidebar_promo") = 'object');--> statement-breakpoint
ALTER TABLE "communities" ADD CONSTRAINT "communities_locked_visibility_check" CHECK ("communities"."locked_visibility" in ('show', 'hide'));--> statement-breakpoint
ALTER TABLE "community_channels" ADD CONSTRAINT "community_channels_description_check" CHECK ("community_channels"."description" is null or char_length("community_channels"."description") <= 300);--> statement-breakpoint
ALTER TABLE "community_channels" ADD CONSTRAINT "community_channels_icon_check" CHECK ("community_channels"."icon" is null or "community_channels"."icon" ~ '^[a-z0-9-]{1,40}$');--> statement-breakpoint
ALTER TABLE "community_channels" ADD CONSTRAINT "community_channels_posting_rule_check" CHECK ("community_channels"."posting_rule" in ('all', 'tier', 'team'));--> statement-breakpoint
ALTER TABLE "community_channels" ADD CONSTRAINT "community_channels_read_only_note_check" CHECK ("community_channels"."read_only_note" is null or char_length("community_channels"."read_only_note") <= 200);