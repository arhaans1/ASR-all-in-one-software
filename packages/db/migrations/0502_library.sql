CREATE TABLE "media_folders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"parent_id" uuid,
	"name" text NOT NULL,
	"system_key" text,
	"funnel_id" uuid,
	"position" integer DEFAULT 1000 NOT NULL,
	"hidden" boolean DEFAULT false NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "media_folders_id_sub_key" UNIQUE("id","sub_account_id"),
	CONSTRAINT "media_folders_system_key" UNIQUE("sub_account_id","system_key"),
	CONSTRAINT "media_folders_name_check" CHECK (length(btrim("media_folders"."name")) between 1 and 80 and strpos("media_folders"."name", '/') = 0 and "media_folders"."name" = btrim("media_folders"."name")),
	CONSTRAINT "media_folders_parent_check" CHECK ("media_folders"."parent_id" is distinct from "media_folders"."id"),
	CONSTRAINT "media_folders_system_key_check" CHECK ("media_folders"."system_key" ~ '^[a-z0-9_]+(/[a-z0-9_]+)?$')
);
--> statement-breakpoint
CREATE TABLE "agency_delivery" (
	"agency_id" uuid PRIMARY KEY NOT NULL,
	"starter" text,
	"library_folders" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"updated_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agency_delivery_library_folders_check" CHECK (jsonb_typeof("agency_delivery"."library_folders") = 'array')
);
--> statement-breakpoint
ALTER TABLE "media_assets" DROP CONSTRAINT "media_assets_folder_check";--> statement-breakpoint
ALTER TABLE "media_assets" DROP CONSTRAINT "media_assets_mime_check";--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "folder_id" uuid;--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "bucket" text DEFAULT 'media' NOT NULL;--> statement-breakpoint
ALTER TABLE "media_folders" ADD CONSTRAINT "media_folders_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_folders" ADD CONSTRAINT "media_folders_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_folders" ADD CONSTRAINT "media_folders_parent_fk" FOREIGN KEY ("parent_id","sub_account_id") REFERENCES "public"."media_folders"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_delivery" ADD CONSTRAINT "agency_delivery_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_delivery" ADD CONSTRAINT "agency_delivery_updated_by_profiles_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "media_folders_name_key" ON "media_folders" USING btree ("sub_account_id",coalesce("parent_id", '00000000-0000-0000-0000-000000000000'::uuid),lower("name"));--> statement-breakpoint
CREATE INDEX "media_folders_parent_idx" ON "media_folders" USING btree ("sub_account_id","parent_id");--> statement-breakpoint
CREATE INDEX "media_folders_funnel_idx" ON "media_folders" USING btree ("funnel_id");--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_folder_fk" FOREIGN KEY ("folder_id","sub_account_id") REFERENCES "public"."media_folders"("id","sub_account_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "media_assets_folder_idx" ON "media_assets" USING btree ("sub_account_id","folder_id");--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_bucket_check" CHECK (("media_assets"."bucket" = 'media' and ("media_assets"."mime" like 'image/%' or "media_assets"."mime" like 'video/%')) or ("media_assets"."bucket" = 'library' and "media_assets"."mime" not like 'image/%' and "media_assets"."mime" not like 'video/%'));--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_folder_check" CHECK ("media_assets"."folder" in ('brand', 'coach_images', 'testimonials', 'case_studies', 'product_boxes', 'lms_banners', 'image_ads', 'emails', 'social', 'other'));--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_mime_check" CHECK ("media_assets"."mime" in ('image/png', 'image/jpeg', 'image/webp', 'image/gif', 'video/mp4', 'video/quicktime', 'application/pdf', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'));