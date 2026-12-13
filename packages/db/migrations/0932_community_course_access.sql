-- "Courses in this group" (docs/COURSES.md "Courses in a group"): a group gives a course to its members, everyone in
-- it (`included`), from a level (`level`) or shown with its price (`paid`). A new table; nothing existing changes.
CREATE TABLE "community_course_access" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"community_id" uuid NOT NULL,
	"course_id" uuid NOT NULL,
	"mode" text DEFAULT 'included' NOT NULL,
	"level" integer,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "community_course_access_key" UNIQUE("community_id","course_id"),
	CONSTRAINT "community_course_access_mode_check" CHECK ("community_course_access"."mode" in ('included', 'level', 'paid')),
	CONSTRAINT "community_course_access_level_check" CHECK (("community_course_access"."mode" = 'level') = ("community_course_access"."level" is not null) and ("community_course_access"."level" is null or "community_course_access"."level" between 2 and 9))
);
--> statement-breakpoint
ALTER TABLE "community_course_access" ADD CONSTRAINT "community_course_access_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_course_access" ADD CONSTRAINT "community_course_access_community_fk" FOREIGN KEY ("community_id","sub_account_id") REFERENCES "public"."communities"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "community_course_access" ADD CONSTRAINT "community_course_access_course_fk" FOREIGN KEY ("course_id","sub_account_id") REFERENCES "public"."courses"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "community_course_access_course_idx" ON "community_course_access" USING btree ("course_id");
