CREATE TABLE "billing_document_sign_reminders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"signer_id" uuid,
	"round" timestamp with time zone NOT NULL,
	"n" integer NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_document_sign_reminders_key" UNIQUE NULLS NOT DISTINCT("document_id","signer_id","round","n"),
	CONSTRAINT "billing_document_sign_reminders_n_check" CHECK ("billing_document_sign_reminders"."n" between 1 and 5)
);
--> statement-breakpoint
ALTER TABLE "billing_settings" ADD COLUMN "sign_reminders_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "billing_settings" ADD COLUMN "sign_reminder_every" integer DEFAULT 3 NOT NULL;--> statement-breakpoint
ALTER TABLE "billing_settings" ADD COLUMN "sign_reminder_max" integer DEFAULT 3 NOT NULL;--> statement-breakpoint
ALTER TABLE "billing_document_sign_reminders" ADD CONSTRAINT "billing_document_sign_reminders_signer_id_billing_document_signers_id_fk" FOREIGN KEY ("signer_id") REFERENCES "public"."billing_document_signers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_document_sign_reminders" ADD CONSTRAINT "billing_document_sign_reminders_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_document_sign_reminders" ADD CONSTRAINT "billing_document_sign_reminders_document_fk" FOREIGN KEY ("document_id","sub_account_id") REFERENCES "public"."billing_documents"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_settings" ADD CONSTRAINT "billing_settings_sign_reminders_check" CHECK ("billing_settings"."sign_reminder_every" between 1 and 14 and "billing_settings"."sign_reminder_max" between 1 and 5);