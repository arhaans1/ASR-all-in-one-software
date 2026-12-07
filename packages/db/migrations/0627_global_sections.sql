CREATE TABLE "global_sections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"name" text NOT NULL,
	"section" jsonb NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "global_sections_name_check" CHECK (char_length(btrim("global_sections"."name")) between 1 and 80),
	CONSTRAINT "global_sections_section_check" CHECK (jsonb_typeof("global_sections"."section") = 'object' and "global_sections"."section" ? 'type' and pg_column_size("global_sections"."section") <= 200000)
);
--> statement-breakpoint
ALTER TABLE "global_sections" ADD CONSTRAINT "global_sections_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "global_sections" ADD CONSTRAINT "global_sections_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "global_sections_sub_account_idx" ON "global_sections" USING btree ("sub_account_id","name");