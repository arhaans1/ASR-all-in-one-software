ALTER TABLE "snapshots" ADD COLUMN "share_token" text;--> statement-breakpoint
ALTER TABLE "snapshots" ADD COLUMN "shared_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "snapshots" ADD COLUMN "imported_from" text;--> statement-breakpoint
ALTER TABLE "snapshots" ADD CONSTRAINT "snapshots_share_token_key" UNIQUE("share_token");