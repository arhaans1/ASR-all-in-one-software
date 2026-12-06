CREATE TABLE "agency_menu_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"label" text NOT NULL,
	"url" text NOT NULL,
	"open_in" text DEFAULT 'new_tab' NOT NULL,
	"sub_account_ids" uuid[],
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agency_menu_links_label_check" CHECK (char_length("agency_menu_links"."label") between 1 and 40),
	CONSTRAINT "agency_menu_links_url_check" CHECK ("agency_menu_links"."url" ~ '^https://[^\s]+$' and char_length("agency_menu_links"."url") <= 2000),
	CONSTRAINT "agency_menu_links_open_in_check" CHECK ("agency_menu_links"."open_in" in ('new_tab', 'embed'))
);
--> statement-breakpoint
ALTER TABLE "agency_menu_links" ADD CONSTRAINT "agency_menu_links_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "agency_menu_links_agency_idx" ON "agency_menu_links" USING btree ("agency_id","position");