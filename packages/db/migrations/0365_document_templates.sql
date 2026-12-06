CREATE TABLE "billing_document_templates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"name" text NOT NULL,
	"title" text,
	"gst_mode" text DEFAULT 'gst' NOT NULL,
	"lines" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"body" text,
	"notes" text,
	"terms" text,
	"show_bank_details" boolean DEFAULT true NOT NULL,
	"payment_link" boolean DEFAULT false NOT NULL,
	"requires_signature" boolean DEFAULT false NOT NULL,
	"due_days" integer,
	"payment_schedule" jsonb,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_document_templates_kind_check" CHECK ("billing_document_templates"."kind" in ('proposal', 'estimate', 'contract', 'invoice')),
	CONSTRAINT "billing_document_templates_gst_mode_check" CHECK ("billing_document_templates"."gst_mode" in ('gst', 'non_gst')),
	CONSTRAINT "billing_document_templates_name_check" CHECK (length(btrim("billing_document_templates"."name")) between 1 and 80),
	CONSTRAINT "billing_document_templates_due_days_check" CHECK ("billing_document_templates"."due_days" is null or "billing_document_templates"."due_days" between 0 and 365),
	CONSTRAINT "billing_document_templates_lines_check" CHECK (jsonb_typeof("billing_document_templates"."lines") = 'array' and jsonb_array_length("billing_document_templates"."lines") <= 100),
	CONSTRAINT "billing_document_templates_schedule_check" CHECK ("billing_document_templates"."payment_schedule" is null or ("billing_document_templates"."kind" = 'invoice' and jsonb_typeof("billing_document_templates"."payment_schedule") = 'array' and jsonb_array_length("billing_document_templates"."payment_schedule") between 2 and 12)),
	CONSTRAINT "billing_document_templates_lengths_check" CHECK (length("billing_document_templates"."title") <= 200 and length("billing_document_templates"."body") <= 50000 and length("billing_document_templates"."notes") <= 5000 and length("billing_document_templates"."terms") <= 20000)
);
--> statement-breakpoint
ALTER TABLE "billing_document_templates" ADD CONSTRAINT "billing_document_templates_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_document_templates" ADD CONSTRAINT "billing_document_templates_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "billing_document_templates_name_key" ON "billing_document_templates" USING btree ("sub_account_id",lower("name"));