CREATE TABLE "module_unlock_notices" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"enrollment_id" uuid NOT NULL,
	"module_id" uuid NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "module_unlock_notices_enrollment_id_module_id_pk" PRIMARY KEY("enrollment_id","module_id")
);
--> statement-breakpoint
ALTER TABLE "courses" ADD COLUMN "unlock_emails" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "member_profiles" ADD COLUMN "notify_unlocks" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "module_unlock_notices" ADD CONSTRAINT "module_unlock_notices_enrollment_id_course_enrollments_id_fk" FOREIGN KEY ("enrollment_id") REFERENCES "public"."course_enrollments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "module_unlock_notices" ADD CONSTRAINT "module_unlock_notices_module_id_course_modules_id_fk" FOREIGN KEY ("module_id") REFERENCES "public"."course_modules"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "module_unlock_notices" ADD CONSTRAINT "module_unlock_notices_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "module_unlock_notices_sub_account_idx" ON "module_unlock_notices" USING btree ("sub_account_id");