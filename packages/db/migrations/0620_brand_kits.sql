CREATE TABLE "brand_kits" (
	"sub_account_id" uuid PRIMARY KEY NOT NULL,
	"agency_id" uuid NOT NULL,
	"colors" text[] DEFAULT '{}'::text[] NOT NULL,
	"font" text DEFAULT 'sans' NOT NULL,
	"tagline" text,
	"voice" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "brand_kits_colors_check" CHECK (cardinality("brand_kits"."colors") <= 8 and array_to_string("brand_kits"."colors", ',') ~ '^(#[0-9a-f]{6}(,#[0-9a-f]{6})*)?$'),
	CONSTRAINT "brand_kits_font_check" CHECK ("brand_kits"."font" in ('sans', 'serif')),
	CONSTRAINT "brand_kits_lengths_check" CHECK (("brand_kits"."tagline" is null or char_length("brand_kits"."tagline") <= 200) and ("brand_kits"."voice" is null or char_length("brand_kits"."voice") <= 1000))
);
--> statement-breakpoint
ALTER TABLE "brand_kits" ADD CONSTRAINT "brand_kits_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;