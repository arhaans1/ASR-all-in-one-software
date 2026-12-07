CREATE TABLE "media_folders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"folder" text NOT NULL,
	"parent_id" uuid,
	"name" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "media_folders_id_sub_key" UNIQUE("id","sub_account_id"),
	CONSTRAINT "media_folders_folder_check" CHECK ("media_folders"."folder" in ('brand', 'coach_images', 'testimonials', 'case_studies', 'product_boxes', 'lms_banners', 'image_ads', 'emails', 'social', 'other')),
	CONSTRAINT "media_folders_name_check" CHECK (length(btrim("media_folders"."name")) between 1 and 80 and strpos("media_folders"."name", '/') = 0),
	CONSTRAINT "media_folders_parent_check" CHECK ("media_folders"."parent_id" is distinct from "media_folders"."id")
);
--> statement-breakpoint
ALTER TABLE "media_assets" DROP CONSTRAINT "media_assets_folder_check";--> statement-breakpoint
ALTER TABLE "media_assets" DROP CONSTRAINT "media_assets_mime_check";--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "folder_id" uuid;--> statement-breakpoint
ALTER TABLE "media_folders" ADD CONSTRAINT "media_folders_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_folders" ADD CONSTRAINT "media_folders_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_folders" ADD CONSTRAINT "media_folders_parent_fk" FOREIGN KEY ("parent_id","sub_account_id") REFERENCES "public"."media_folders"("id","sub_account_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "media_folders_sub_account_idx" ON "media_folders" USING btree ("sub_account_id","folder","parent_id");--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_folder_fk" FOREIGN KEY ("folder_id","sub_account_id") REFERENCES "public"."media_folders"("id","sub_account_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "media_assets_folder_idx" ON "media_assets" USING btree ("folder_id");--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_folder_check" CHECK ("media_assets"."folder" in ('brand', 'coach_images', 'testimonials', 'case_studies', 'product_boxes', 'lms_banners', 'image_ads', 'emails', 'social', 'other'));--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_mime_check" CHECK ("media_assets"."mime" in ('image/png', 'image/jpeg', 'image/webp', 'image/gif', 'video/mp4', 'video/quicktime', 'application/pdf'));