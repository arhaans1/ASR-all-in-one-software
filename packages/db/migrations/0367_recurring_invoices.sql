CREATE TABLE "billing_recurring_invoices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"template_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"client" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"company_id" uuid,
	"every" integer DEFAULT 1 NOT NULL,
	"unit" text DEFAULT 'month' NOT NULL,
	"start_on" date NOT NULL,
	"next_on" date NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	"max_count" integer,
	"auto_send" boolean DEFAULT true NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"last_document_id" uuid,
	"last_error" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_recurring_invoices_every_check" CHECK ("billing_recurring_invoices"."every" between 1 and 12),
	CONSTRAINT "billing_recurring_invoices_unit_check" CHECK ("billing_recurring_invoices"."unit" in ('week', 'month', 'year')),
	CONSTRAINT "billing_recurring_invoices_status_check" CHECK ("billing_recurring_invoices"."status" in ('active', 'paused', 'ended')),
	CONSTRAINT "billing_recurring_invoices_count_check" CHECK ("billing_recurring_invoices"."count" >= 0 and ("billing_recurring_invoices"."max_count" is null or "billing_recurring_invoices"."max_count" between 1 and 120))
);
--> statement-breakpoint
ALTER TABLE "billing_documents" ADD COLUMN "recurring_id" uuid;--> statement-breakpoint
ALTER TABLE "billing_recurring_invoices" ADD CONSTRAINT "billing_recurring_invoices_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_recurring_invoices" ADD CONSTRAINT "billing_recurring_invoices_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "billing_recurring_invoices_due_idx" ON "billing_recurring_invoices" USING btree ("next_on") WHERE "billing_recurring_invoices"."status" = 'active';--> statement-breakpoint
CREATE INDEX "billing_recurring_invoices_sub_account_idx" ON "billing_recurring_invoices" USING btree ("sub_account_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "billing_recurring_invoices_template_idx" ON "billing_recurring_invoices" USING btree ("template_id");--> statement-breakpoint
CREATE INDEX "billing_recurring_invoices_contact_idx" ON "billing_recurring_invoices" USING btree ("contact_id");--> statement-breakpoint
CREATE INDEX "billing_documents_recurring_idx" ON "billing_documents" USING btree ("recurring_id");