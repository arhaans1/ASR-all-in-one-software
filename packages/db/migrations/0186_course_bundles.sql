CREATE TABLE "course_bundle_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"bundle_id" uuid NOT NULL,
	"course_id" uuid NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "course_bundle_items_key" UNIQUE("bundle_id","course_id"),
	CONSTRAINT "course_bundle_items_self_check" CHECK ("course_bundle_items"."bundle_id" <> "course_bundle_items"."course_id")
);
--> statement-breakpoint
ALTER TABLE "course_bundle_items" ADD CONSTRAINT "course_bundle_items_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course_bundle_items" ADD CONSTRAINT "course_bundle_items_bundle_fk" FOREIGN KEY ("bundle_id","sub_account_id") REFERENCES "public"."courses"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "course_bundle_items" ADD CONSTRAINT "course_bundle_items_course_fk" FOREIGN KEY ("course_id","sub_account_id") REFERENCES "public"."courses"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "course_bundle_items_course_idx" ON "course_bundle_items" USING btree ("course_id");