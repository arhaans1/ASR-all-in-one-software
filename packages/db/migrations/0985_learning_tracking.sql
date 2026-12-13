CREATE TABLE "lesson_watch_stats" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"enrollment_id" uuid NOT NULL,
	"lesson_id" uuid NOT NULL,
	"seconds_watched" integer DEFAULT 0 NOT NULL,
	"max_position" integer DEFAULT 0 NOT NULL,
	"last_position" integer DEFAULT 0 NOT NULL,
	"duration_seconds" integer,
	"coverage" text DEFAULT repeat('0', 100) NOT NULL,
	"percent_watched" integer DEFAULT 0 NOT NULL,
	"sessions" integer DEFAULT 1 NOT NULL,
	"first_watched_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_watched_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lesson_watch_stats_enrollment_id_lesson_id_pk" PRIMARY KEY("enrollment_id","lesson_id"),
	CONSTRAINT "lesson_watch_stats_coverage_check" CHECK ("lesson_watch_stats"."coverage" ~ '^[01]{100}$'),
	CONSTRAINT "lesson_watch_stats_numbers_check" CHECK ("lesson_watch_stats"."seconds_watched" >= 0 and "lesson_watch_stats"."max_position" between 0 and 86400 and "lesson_watch_stats"."last_position" between 0 and 86400 and "lesson_watch_stats"."percent_watched" between 0 and 100 and "lesson_watch_stats"."sessions" >= 1),
	CONSTRAINT "lesson_watch_stats_duration_check" CHECK ("lesson_watch_stats"."duration_seconds" is null or "lesson_watch_stats"."duration_seconds" between 1 and 86400)
);
--> statement-breakpoint
CREATE TABLE "portal_visits" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"day" date NOT NULL,
	"first_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_at" timestamp with time zone DEFAULT now() NOT NULL,
	"page_views" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "portal_visits_contact_id_day_pk" PRIMARY KEY("contact_id","day"),
	CONSTRAINT "portal_visits_page_views_check" CHECK ("portal_visits"."page_views" >= 1)
);
--> statement-breakpoint
ALTER TABLE "courses" ADD COLUMN "complete_at_percent" integer;--> statement-breakpoint
ALTER TABLE "lesson_watch_stats" ADD CONSTRAINT "lesson_watch_stats_enrollment_id_course_enrollments_id_fk" FOREIGN KEY ("enrollment_id") REFERENCES "public"."course_enrollments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lesson_watch_stats" ADD CONSTRAINT "lesson_watch_stats_lesson_id_course_lessons_id_fk" FOREIGN KEY ("lesson_id") REFERENCES "public"."course_lessons"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lesson_watch_stats" ADD CONSTRAINT "lesson_watch_stats_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_visits" ADD CONSTRAINT "portal_visits_contact_id_contacts_id_fk" FOREIGN KEY ("contact_id") REFERENCES "public"."contacts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "portal_visits" ADD CONSTRAINT "portal_visits_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "lesson_watch_stats_lesson_idx" ON "lesson_watch_stats" USING btree ("lesson_id");--> statement-breakpoint
CREATE INDEX "lesson_watch_stats_sub_account_idx" ON "lesson_watch_stats" USING btree ("sub_account_id");--> statement-breakpoint
CREATE INDEX "portal_visits_sub_account_day_idx" ON "portal_visits" USING btree ("sub_account_id","day");--> statement-breakpoint
ALTER TABLE "courses" ADD CONSTRAINT "courses_complete_at_percent_check" CHECK ("courses"."complete_at_percent" is null or "courses"."complete_at_percent" between 50 and 100);