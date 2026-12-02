CREATE TABLE "media_assets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"funnel_id" uuid,
	"folder" text DEFAULT 'other' NOT NULL,
	"name" text NOT NULL,
	"path" text NOT NULL,
	"mime" text NOT NULL,
	"size_bytes" integer DEFAULT 0 NOT NULL,
	"width" integer,
	"height" integer,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"role" text,
	"generated" boolean DEFAULT false NOT NULL,
	"job_id" uuid,
	"quality" text,
	"draft_path" text,
	"deleted_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "media_assets_path_key" UNIQUE("path"),
	CONSTRAINT "media_assets_folder_check" CHECK ("media_assets"."folder" in ('brand', 'product_boxes', 'lms_banners', 'image_ads', 'testimonials', 'other')),
	CONSTRAINT "media_assets_path_check" CHECK (split_part("media_assets"."path", '/', 1) = "media_assets"."sub_account_id"::text),
	CONSTRAINT "media_assets_mime_check" CHECK ("media_assets"."mime" in ('image/png', 'image/jpeg', 'image/webp', 'image/gif'))
);
--> statement-breakpoint
ALTER TABLE "ai_jobs" DROP CONSTRAINT "ai_jobs_kind_check";--> statement-breakpoint
ALTER TABLE "ai_jobs" ADD COLUMN "run_after" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_job_id_ai_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."ai_jobs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "media_assets_sub_account_idx" ON "media_assets" USING btree ("sub_account_id","folder","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "media_assets_job_idx" ON "media_assets" USING btree ("job_id");--> statement-breakpoint
ALTER TABLE "ai_jobs" ADD CONSTRAINT "ai_jobs_kind_check" CHECK ("ai_jobs"."kind" in ('sales_copy', 'ad_copy', 'page_build', 'mockups', 'lms_banners', 'image_ads'));