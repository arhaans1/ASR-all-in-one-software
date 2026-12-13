ALTER TABLE "portal_settings" ADD COLUMN "slug" text;--> statement-breakpoint
CREATE UNIQUE INDEX "portal_settings_slug_key" ON "portal_settings" USING btree ("slug");--> statement-breakpoint
ALTER TABLE "portal_settings" ADD CONSTRAINT "portal_settings_slug_check" CHECK ("portal_settings"."slug" is null or "portal_settings"."slug" ~ '^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$');