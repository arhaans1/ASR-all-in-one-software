CREATE TABLE "asset_folders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"website_id" uuid,
	"parent_id" uuid,
	"name" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "asset_folders_id_sub_account_key" UNIQUE("id","sub_account_id"),
	CONSTRAINT "asset_folders_kind_check" CHECK ("asset_folders"."kind" in ('funnel', 'website', 'page')),
	CONSTRAINT "asset_folders_website_check" CHECK (("asset_folders"."kind" = 'page') = ("asset_folders"."website_id" is not null)),
	CONSTRAINT "asset_folders_name_check" CHECK (char_length("asset_folders"."name") between 1 and 60 and "asset_folders"."name" = btrim("asset_folders"."name")),
	CONSTRAINT "asset_folders_parent_check" CHECK ("asset_folders"."parent_id" is null or "asset_folders"."parent_id" <> "asset_folders"."id")
);
--> statement-breakpoint
CREATE TABLE "websites" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"name" text NOT NULL,
	"domain_id" uuid,
	"home_page_id" uuid,
	"nav" jsonb DEFAULT '{"items":[],"cta":null}'::jsonb NOT NULL,
	"footer" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"theme" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"folder_id" uuid,
	"status" text DEFAULT 'draft' NOT NULL,
	"published_chrome" jsonb,
	"published_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "websites_id_sub_account_key" UNIQUE("id","sub_account_id"),
	CONSTRAINT "websites_domain_key" UNIQUE("domain_id"),
	CONSTRAINT "websites_status_check" CHECK ("websites"."status" in ('draft', 'published')),
	CONSTRAINT "websites_name_check" CHECK (char_length("websites"."name") between 1 and 80 and "websites"."name" = btrim("websites"."name")),
	CONSTRAINT "websites_nav_check" CHECK (jsonb_typeof("websites"."nav") = 'object' and pg_column_size("websites"."nav") <= 100000),
	CONSTRAINT "websites_footer_check" CHECK (jsonb_typeof("websites"."footer") = 'object' and pg_column_size("websites"."footer") <= 50000),
	CONSTRAINT "websites_theme_check" CHECK (jsonb_typeof("websites"."theme") = 'object' and pg_column_size("websites"."theme") <= 10000)
);
--> statement-breakpoint
ALTER TABLE "pages" ADD COLUMN "website_id" uuid;--> statement-breakpoint
ALTER TABLE "pages" ADD COLUMN "site_folder_id" uuid;--> statement-breakpoint
ALTER TABLE "funnels" ADD COLUMN "folder_id" uuid;--> statement-breakpoint
ALTER TABLE "asset_folders" ADD CONSTRAINT "asset_folders_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_folders" ADD CONSTRAINT "asset_folders_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "websites" ADD CONSTRAINT "websites_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "websites" ADD CONSTRAINT "websites_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "asset_folders_name_key" ON "asset_folders" USING btree ("sub_account_id","kind",coalesce("website_id", '00000000-0000-0000-0000-000000000000'::uuid),coalesce("parent_id", '00000000-0000-0000-0000-000000000000'::uuid),lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "websites_name_key" ON "websites" USING btree ("sub_account_id",lower("name"));--> statement-breakpoint
CREATE INDEX "pages_website_idx" ON "pages" USING btree ("website_id");--> statement-breakpoint
CREATE INDEX "funnels_folder_idx" ON "funnels" USING btree ("sub_account_id","folder_id");--> statement-breakpoint
ALTER TABLE "domains" ADD CONSTRAINT "domains_id_sub_account_key" UNIQUE("id","sub_account_id");