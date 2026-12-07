CREATE TABLE "contact_calls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"direction" text DEFAULT 'outbound' NOT NULL,
	"outcome" text NOT NULL,
	"duration_seconds" integer,
	"notes" text,
	"called_at" timestamp with time zone DEFAULT now() NOT NULL,
	"logged_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contact_calls_direction_check" CHECK ("contact_calls"."direction" in ('outbound', 'inbound')),
	CONSTRAINT "contact_calls_outcome_check" CHECK ("contact_calls"."outcome" in ('connected', 'no_answer', 'voicemail', 'busy', 'wrong_number')),
	CONSTRAINT "contact_calls_duration_check" CHECK ("contact_calls"."duration_seconds" is null or "contact_calls"."duration_seconds" between 0 and 86400),
	CONSTRAINT "contact_calls_notes_check" CHECK ("contact_calls"."notes" is null or length("contact_calls"."notes") <= 10000)
);
--> statement-breakpoint
ALTER TABLE "contact_notes" ADD COLUMN "pinned_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "contact_calls" ADD CONSTRAINT "contact_calls_logged_by_profiles_id_fk" FOREIGN KEY ("logged_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_calls" ADD CONSTRAINT "contact_calls_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_calls" ADD CONSTRAINT "contact_calls_contact_fk" FOREIGN KEY ("contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "contact_calls_contact_idx" ON "contact_calls" USING btree ("contact_id","called_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "contact_calls_sub_account_idx" ON "contact_calls" USING btree ("sub_account_id","called_at");