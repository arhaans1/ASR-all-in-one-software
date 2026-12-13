CREATE TABLE "booking_menus" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"calendar_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "booking_menus_name_check" CHECK (char_length(btrim("booking_menus"."name")) between 1 and 120),
	CONSTRAINT "booking_menus_description_check" CHECK ("booking_menus"."description" is null or char_length("booking_menus"."description") <= 2000),
	CONSTRAINT "booking_menus_calendars_check" CHECK (cardinality("booking_menus"."calendar_ids") <= 20),
	CONSTRAINT "booking_menus_status_check" CHECK ("booking_menus"."status" in ('active', 'inactive'))
);
--> statement-breakpoint
ALTER TABLE "booking_menus" ADD CONSTRAINT "booking_menus_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "booking_menus_sub_account_idx" ON "booking_menus" USING btree ("sub_account_id");