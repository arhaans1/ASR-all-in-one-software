CREATE TABLE "trigger_link_clicks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"link_id" uuid NOT NULL,
	"contact_id" uuid,
	"clicked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "trigger_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"name" text NOT NULL,
	"slug" text NOT NULL,
	"destination_url" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trigger_links_slug_key" UNIQUE("sub_account_id","slug"),
	CONSTRAINT "trigger_links_id_sub_account_key" UNIQUE("id","sub_account_id"),
	CONSTRAINT "trigger_links_slug_check" CHECK ("trigger_links"."slug" ~ '^[a-z0-9][a-z0-9-]{0,48}$')
);
--> statement-breakpoint
ALTER TABLE "workflows" ADD COLUMN "date_checked_on" date;--> statement-breakpoint
ALTER TABLE "trigger_link_clicks" ADD CONSTRAINT "trigger_link_clicks_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trigger_link_clicks" ADD CONSTRAINT "trigger_link_clicks_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trigger_link_clicks" ADD CONSTRAINT "trigger_link_clicks_link_fk" FOREIGN KEY ("link_id","sub_account_id") REFERENCES "public"."trigger_links"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trigger_links" ADD CONSTRAINT "trigger_links_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trigger_links" ADD CONSTRAINT "trigger_links_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "trigger_link_clicks_link_idx" ON "trigger_link_clicks" USING btree ("link_id","clicked_at");