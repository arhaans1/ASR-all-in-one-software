ALTER TABLE "subscriptions" ADD COLUMN "document_id" uuid;--> statement-breakpoint
ALTER TABLE "subscriptions" ADD COLUMN "checkout_url" text;--> statement-breakpoint
ALTER TABLE "billing_documents" ADD COLUMN "order_id" uuid;