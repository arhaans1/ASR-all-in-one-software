ALTER TABLE "credit_notes" ADD COLUMN "emailed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "invoices" ADD COLUMN "emailed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tax_profiles" ADD COLUMN "email_buyers" boolean DEFAULT true NOT NULL;