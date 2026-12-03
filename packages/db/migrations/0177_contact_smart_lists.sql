CREATE TABLE "contact_smart_lists" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"name" text NOT NULL,
	"filter" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contact_smart_lists_name_check" CHECK (length(btrim("contact_smart_lists"."name")) between 1 and 80)
);
--> statement-breakpoint
ALTER TABLE "contact_smart_lists" ADD CONSTRAINT "contact_smart_lists_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_smart_lists" ADD CONSTRAINT "contact_smart_lists_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "contact_smart_lists_sub_account_idx" ON "contact_smart_lists" USING btree ("sub_account_id","position");--> statement-breakpoint
CREATE UNIQUE INDEX "contact_smart_lists_name_key" ON "contact_smart_lists" USING btree ("sub_account_id",lower("name"));