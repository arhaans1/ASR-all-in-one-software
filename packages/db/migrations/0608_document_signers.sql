CREATE TABLE "billing_document_signers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"contact_id" uuid,
	"name" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"signed_at" timestamp with time zone,
	"signer_name" text,
	"signature" text,
	"signer_ip" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_document_signers_contact_key" UNIQUE("document_id","contact_id"),
	CONSTRAINT "billing_document_signers_lengths_check" CHECK (length(btrim("billing_document_signers"."name")) between 1 and 120 and length("billing_document_signers"."signer_name") <= 120 and length("billing_document_signers"."signature") <= 5000 and length("billing_document_signers"."signer_ip") <= 64)
);
--> statement-breakpoint
ALTER TABLE "billing_documents" ADD COLUMN "countersign" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "billing_documents" ADD COLUMN "countersigned_by" uuid;--> statement-breakpoint
ALTER TABLE "billing_documents" ADD COLUMN "countersigner_name" text;--> statement-breakpoint
ALTER TABLE "billing_documents" ADD COLUMN "countersignature" text;--> statement-breakpoint
ALTER TABLE "billing_documents" ADD COLUMN "countersigned_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "billing_document_signers" ADD CONSTRAINT "billing_document_signers_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_document_signers" ADD CONSTRAINT "billing_document_signers_document_fk" FOREIGN KEY ("document_id","sub_account_id") REFERENCES "public"."billing_documents"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "billing_document_signers_document_idx" ON "billing_document_signers" USING btree ("document_id","position");--> statement-breakpoint
CREATE INDEX "billing_document_signers_contact_idx" ON "billing_document_signers" USING btree ("contact_id");--> statement-breakpoint
ALTER TABLE "billing_documents" ADD CONSTRAINT "billing_documents_countersigned_by_profiles_id_fk" FOREIGN KEY ("countersigned_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_documents" ADD CONSTRAINT "billing_documents_countersign_check" CHECK (length("billing_documents"."countersigner_name") <= 120 and length("billing_documents"."countersignature") <= 5000);