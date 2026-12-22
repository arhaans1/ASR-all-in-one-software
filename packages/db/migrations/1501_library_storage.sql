-- Library files up to 20 GiB, any safe file type, storage limits and "Import from Google Drive" (docs/R2.md,
-- docs/DRIVE-IMPORT.md). Additive: sizes widen to bigint, the file type and bucket checks only get looser, new columns
-- are nullable or keep today's meaning ('supabase'), and no row is changed or removed. Functions and policies: 1502.
CREATE TABLE "drive_connections" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"google_email" text NOT NULL,
	"refresh_token_encrypted" text NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "drive_import_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"job_id" uuid NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"drive_file_id" text NOT NULL,
	"name" text NOT NULL,
	"folder_path" text DEFAULT '' NOT NULL,
	"folder_id" uuid,
	"drive_mime" text NOT NULL,
	"version" text NOT NULL,
	"size_bytes" bigint,
	"bytes_done" bigint DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"reason" text,
	"attempts" integer DEFAULT 0 NOT NULL,
	"path" text,
	"upload_id" text,
	"media_asset_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "drive_import_items_status_check" CHECK ("drive_import_items"."status" in ('pending', 'copying', 'copied', 'skipped', 'failed'))
);
--> statement-breakpoint
CREATE TABLE "drive_import_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"created_by" uuid NOT NULL,
	"google_email" text NOT NULL,
	"folder_id" uuid,
	"sources" jsonb NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"error" text,
	"worker" text,
	"lease_until" timestamp with time zone,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "drive_import_jobs_status_check" CHECK ("drive_import_jobs"."status" in ('queued', 'scanning', 'copying', 'done', 'failed', 'cancelled')),
	CONSTRAINT "drive_import_jobs_sources_check" CHECK (jsonb_typeof("drive_import_jobs"."sources") = 'array' and jsonb_array_length("drive_import_jobs"."sources") between 1 and 200)
);
--> statement-breakpoint
CREATE TABLE "storage_trash" (
	"path" text PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "contact_files" DROP CONSTRAINT "contact_files_size_check";--> statement-breakpoint
ALTER TABLE "media_assets" DROP CONSTRAINT "media_assets_mime_check";--> statement-breakpoint
ALTER TABLE "media_assets" DROP CONSTRAINT "media_assets_bucket_check";--> statement-breakpoint
ALTER TABLE "contact_files" ALTER COLUMN "size_bytes" SET DATA TYPE bigint;--> statement-breakpoint
ALTER TABLE "media_assets" ALTER COLUMN "size_bytes" SET DATA TYPE bigint;--> statement-breakpoint
ALTER TABLE "sub_accounts" ADD COLUMN "storage_limit_bytes" bigint;--> statement-breakpoint
ALTER TABLE "contact_files" ADD COLUMN "storage" text DEFAULT 'supabase' NOT NULL;--> statement-breakpoint
ALTER TABLE "plans" ADD COLUMN "storage_limit_bytes" bigint;--> statement-breakpoint
ALTER TABLE "media_assets" ADD COLUMN "preview_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "drive_connections" ADD CONSTRAINT "drive_connections_user_id_profiles_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drive_import_items" ADD CONSTRAINT "drive_import_items_job_id_drive_import_jobs_id_fk" FOREIGN KEY ("job_id") REFERENCES "public"."drive_import_jobs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drive_import_items" ADD CONSTRAINT "drive_import_items_media_asset_id_media_assets_id_fk" FOREIGN KEY ("media_asset_id") REFERENCES "public"."media_assets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drive_import_items" ADD CONSTRAINT "drive_import_items_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drive_import_jobs" ADD CONSTRAINT "drive_import_jobs_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drive_import_jobs" ADD CONSTRAINT "drive_import_jobs_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "drive_import_jobs" ADD CONSTRAINT "drive_import_jobs_folder_fk" FOREIGN KEY ("folder_id") REFERENCES "public"."media_folders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "drive_import_items_file_key" ON "drive_import_items" USING btree ("job_id","drive_file_id","folder_path");--> statement-breakpoint
CREATE INDEX "drive_import_items_job_idx" ON "drive_import_items" USING btree ("job_id","status");--> statement-breakpoint
CREATE INDEX "drive_import_items_seen_idx" ON "drive_import_items" USING btree ("sub_account_id","drive_file_id") WHERE "drive_import_items"."status" = 'copied';--> statement-breakpoint
CREATE INDEX "drive_import_jobs_sub_account_idx" ON "drive_import_jobs" USING btree ("sub_account_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "drive_import_jobs_live_idx" ON "drive_import_jobs" USING btree ("created_at") WHERE "drive_import_jobs"."status" in ('queued', 'scanning', 'copying');--> statement-breakpoint
CREATE INDEX "storage_trash_created_idx" ON "storage_trash" USING btree ("created_at");--> statement-breakpoint
ALTER TABLE "sub_accounts" ADD CONSTRAINT "sub_accounts_storage_limit_check" CHECK ("sub_accounts"."storage_limit_bytes" is null or "sub_accounts"."storage_limit_bytes" > 0);--> statement-breakpoint
ALTER TABLE "contact_files" ADD CONSTRAINT "contact_files_storage_check" CHECK ("contact_files"."storage" in ('supabase', 'r2'));--> statement-breakpoint
ALTER TABLE "contact_files" ADD CONSTRAINT "contact_files_size_check" CHECK ("contact_files"."size_bytes" between 1 and 21474836480 and ("contact_files"."storage" = 'r2' or "contact_files"."size_bytes" <= 26214400));--> statement-breakpoint
ALTER TABLE "plans" ADD CONSTRAINT "plans_storage_limit_check" CHECK ("plans"."storage_limit_bytes" is null or "plans"."storage_limit_bytes" > 0);--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_mime_check" CHECK (length("media_assets"."mime") <= 150 and "media_assets"."mime" ~ '^[a-z0-9][a-z0-9!#$&^_.+-]*/[a-z0-9][a-z0-9!#$&^_.+-]*$');--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_bucket_check" CHECK ("media_assets"."bucket" = 'library' or ("media_assets"."bucket" = 'media' and "media_assets"."mime" in ('image/png', 'image/jpeg', 'image/webp', 'image/gif', 'video/mp4', 'video/quicktime', 'video/webm', 'video/x-m4v')));--> statement-breakpoint
-- Closed until 1502 adds the policies and grants.
ALTER TABLE public.drive_connections ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE public.drive_import_jobs ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE public.drive_import_items ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE public.storage_trash ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON public.drive_connections, public.drive_import_jobs, public.drive_import_items, public.storage_trash FROM anon, authenticated;
