CREATE TABLE "agency_mailbox_checkers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"encrypted_key" text NOT NULL,
	"key_hint" text NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agency_mailbox_checkers_agency_id_unique" UNIQUE("agency_id"),
	CONSTRAINT "agency_mailbox_checkers_provider_check" CHECK ("agency_mailbox_checkers"."provider" in ('zerobounce', 'neverbounce'))
);
--> statement-breakpoint
ALTER TABLE "agency_mailbox_checkers" ADD CONSTRAINT "agency_mailbox_checkers_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agency_mailbox_checkers" ADD CONSTRAINT "agency_mailbox_checkers_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;