CREATE TABLE "billing_document_payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"amount" integer NOT NULL,
	"method" text NOT NULL,
	"reference" text,
	"paid_at" timestamp with time zone DEFAULT now() NOT NULL,
	"order_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_document_payments_amount_check" CHECK ("billing_document_payments"."amount" > 0),
	CONSTRAINT "billing_document_payments_method_check" CHECK ("billing_document_payments"."method" in ('bank', 'upi', 'cash', 'cheque', 'razorpay', 'other')),
	CONSTRAINT "billing_document_payments_reference_check" CHECK (length("billing_document_payments"."reference") <= 200)
);
--> statement-breakpoint
ALTER TABLE "billing_documents" ADD COLUMN "payment_schedule" jsonb;--> statement-breakpoint
ALTER TABLE "billing_document_payments" ADD CONSTRAINT "billing_document_payments_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_document_payments" ADD CONSTRAINT "billing_document_payments_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_document_payments" ADD CONSTRAINT "billing_document_payments_document_fk" FOREIGN KEY ("document_id","sub_account_id") REFERENCES "public"."billing_documents"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "billing_document_payments_document_idx" ON "billing_document_payments" USING btree ("document_id","paid_at");--> statement-breakpoint
CREATE UNIQUE INDEX "billing_document_payments_order_key" ON "billing_document_payments" USING btree ("order_id") WHERE "billing_document_payments"."order_id" is not null;--> statement-breakpoint
ALTER TABLE "billing_documents" ADD CONSTRAINT "billing_documents_schedule_check" CHECK ("billing_documents"."payment_schedule" is null or (jsonb_typeof("billing_documents"."payment_schedule") = 'array' and jsonb_array_length("billing_documents"."payment_schedule") between 2 and 12));