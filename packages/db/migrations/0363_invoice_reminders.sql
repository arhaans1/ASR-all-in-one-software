CREATE TABLE "billing_document_reminders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	"due_date" date NOT NULL,
	"offset_days" integer NOT NULL,
	"amount" integer NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "billing_document_reminders_offset_check" CHECK ("billing_document_reminders"."offset_days" between -30 and 90)
);
--> statement-breakpoint
ALTER TABLE "billing_documents" ADD COLUMN "reminders" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "billing_settings" ADD COLUMN "reminders_enabled" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "billing_settings" ADD COLUMN "reminder_days" integer[] DEFAULT '{-3,0,3,7}'::int[] NOT NULL;--> statement-breakpoint
ALTER TABLE "billing_document_reminders" ADD CONSTRAINT "billing_document_reminders_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_document_reminders" ADD CONSTRAINT "billing_document_reminders_document_fk" FOREIGN KEY ("document_id","sub_account_id") REFERENCES "public"."billing_documents"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "billing_document_reminders_key" ON "billing_document_reminders" USING btree ("document_id","due_date","offset_days");--> statement-breakpoint
ALTER TABLE "billing_settings" ADD CONSTRAINT "billing_settings_reminder_days_check" CHECK (cardinality("billing_settings"."reminder_days") between 1 and 9 and "billing_settings"."reminder_days" <@ '{-7,-3,-1,0,1,3,7,14,30}'::int[]);