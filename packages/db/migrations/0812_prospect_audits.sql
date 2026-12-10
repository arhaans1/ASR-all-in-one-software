CREATE TABLE "prospect_audits" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"business_name" text NOT NULL,
	"url" text NOT NULL,
	"final_url" text NOT NULL,
	"score" integer NOT NULL,
	"result" jsonb NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "prospect_audits_score_check" CHECK ("prospect_audits"."score" between 0 and 100),
	CONSTRAINT "prospect_audits_name_check" CHECK (char_length("prospect_audits"."business_name") between 1 and 120),
	CONSTRAINT "prospect_audits_url_check" CHECK ("prospect_audits"."url" ~ '^https://' and "prospect_audits"."final_url" ~ '^https://' and char_length("prospect_audits"."url") <= 2000 and char_length("prospect_audits"."final_url") <= 2000)
);
--> statement-breakpoint
ALTER TABLE "prospect_audits" ADD CONSTRAINT "prospect_audits_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "prospect_audits" ADD CONSTRAINT "prospect_audits_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "prospect_audits_agency_idx" ON "prospect_audits" USING btree ("agency_id","created_at");