ALTER TABLE "meta_connections" ADD COLUMN "token_source" text;--> statement-breakpoint
ALTER TABLE "meta_connections" ADD COLUMN "token_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "meta_connections" ADD COLUMN "meta_user_id" text;
