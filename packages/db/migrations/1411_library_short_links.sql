CREATE TABLE "media_short_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"media_asset_id" uuid NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "media_short_links_code_key" UNIQUE("code"),
	CONSTRAINT "media_short_links_asset_key" UNIQUE("media_asset_id"),
	CONSTRAINT "media_short_links_code_check" CHECK ("media_short_links"."code" ~ '^[0-9a-z]{8}$')
);
--> statement-breakpoint
ALTER TABLE "media_short_links" ADD CONSTRAINT "media_short_links_media_asset_id_media_assets_id_fk" FOREIGN KEY ("media_asset_id") REFERENCES "public"."media_assets"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_short_links" ADD CONSTRAINT "media_short_links_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "media_short_links" ADD CONSTRAINT "media_short_links_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "media_short_links_sub_account_idx" ON "media_short_links" USING btree ("sub_account_id");