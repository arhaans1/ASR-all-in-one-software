CREATE TABLE "meta_ad_creatives" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"ad_account_id" text NOT NULL,
	"ad_id" text NOT NULL,
	"ad_name" text,
	"campaign_id" text,
	"adset_id" text,
	"effective_status" text,
	"creative_id" text,
	"thumbnail_url" text,
	"image_url" text,
	"body" text,
	"title" text,
	"call_to_action_type" text,
	"object_type" text,
	"video_id" text,
	"preview_url" text,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "meta_ad_creatives_pkey" PRIMARY KEY("sub_account_id","ad_account_id","ad_id"),
	CONSTRAINT "meta_ad_creatives_account_check" CHECK ("meta_ad_creatives"."ad_account_id" ~ '^act_[0-9]{5,20}$'),
	CONSTRAINT "meta_ad_creatives_ad_check" CHECK ("meta_ad_creatives"."ad_id" ~ '^[0-9]{1,40}$')
);
--> statement-breakpoint
ALTER TABLE "meta_ad_creatives" ADD CONSTRAINT "meta_ad_creatives_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "meta_ad_creatives_agency_idx" ON "meta_ad_creatives" USING btree ("agency_id");--> statement-breakpoint
-- Row-level security from the start (the policies come in 1474); no one but the owner reads until then.
ALTER TABLE "meta_ad_creatives" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
REVOKE ALL ON "meta_ad_creatives" FROM anon;
