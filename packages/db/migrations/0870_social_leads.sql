CREATE TABLE "social_leads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"account_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"leadgen_id" text NOT NULL,
	"form_id" text NOT NULL,
	"form_name" text,
	"page_id" text NOT NULL,
	"ad_id" text,
	"ad_name" text,
	"campaign_name" text,
	"fields" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"submitted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "social_leads_account_leadgen_key" UNIQUE("account_id","leadgen_id"),
	CONSTRAINT "social_leads_ids_check" CHECK ("social_leads"."leadgen_id" ~ '^[0-9]{1,30}$' and "social_leads"."form_id" ~ '^[0-9]{1,30}$' and "social_leads"."page_id" ~ '^[0-9]{1,30}$' and ("social_leads"."ad_id" is null or "social_leads"."ad_id" ~ '^[0-9]{1,30}$')),
	CONSTRAINT "social_leads_names_check" CHECK (coalesce(char_length("social_leads"."form_name"), 0) <= 300 and coalesce(char_length("social_leads"."ad_name"), 0) <= 300 and coalesce(char_length("social_leads"."campaign_name"), 0) <= 300),
	CONSTRAINT "social_leads_fields_check" CHECK (jsonb_typeof("social_leads"."fields") = 'array' and pg_column_size("social_leads"."fields") <= 60000)
);
--> statement-breakpoint
ALTER TABLE "social_leads" ADD CONSTRAINT "social_leads_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_leads" ADD CONSTRAINT "social_leads_account_fk" FOREIGN KEY ("account_id","sub_account_id") REFERENCES "public"."social_accounts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "social_leads" ADD CONSTRAINT "social_leads_contact_fk" FOREIGN KEY ("contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "social_leads_contact_idx" ON "social_leads" USING btree ("contact_id","submitted_at");--> statement-breakpoint
CREATE INDEX "social_leads_form_idx" ON "social_leads" USING btree ("sub_account_id","form_id");