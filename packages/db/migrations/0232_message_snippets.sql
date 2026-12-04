CREATE TABLE "message_snippets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"name" text NOT NULL,
	"subject" text DEFAULT '' NOT NULL,
	"body" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "message_snippets_name_check" CHECK (length(btrim("message_snippets"."name")) between 1 and 80),
	CONSTRAINT "message_snippets_subject_check" CHECK (length("message_snippets"."subject") <= 200),
	CONSTRAINT "message_snippets_body_check" CHECK (length(btrim("message_snippets"."body")) between 1 and 5000)
);
--> statement-breakpoint
ALTER TABLE "message_snippets" ADD CONSTRAINT "message_snippets_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "message_snippets" ADD CONSTRAINT "message_snippets_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "message_snippets_sub_idx" ON "message_snippets" USING btree ("sub_account_id","name");