ALTER TABLE "orders" ADD COLUMN "document_id" uuid;--> statement-breakpoint
ALTER TABLE "billing_documents" ADD COLUMN "auto_email" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "billing_documents" ADD COLUMN "emailed_at" timestamp with time zone;