CREATE TABLE "lesson_video_positions" (
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"enrollment_id" uuid NOT NULL,
	"lesson_id" uuid NOT NULL,
	"position_seconds" integer NOT NULL,
	"duration_seconds" integer,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "lesson_video_positions_enrollment_id_lesson_id_pk" PRIMARY KEY("enrollment_id","lesson_id"),
	CONSTRAINT "lesson_video_positions_position_check" CHECK ("lesson_video_positions"."position_seconds" between 0 and 86400),
	CONSTRAINT "lesson_video_positions_duration_check" CHECK ("lesson_video_positions"."duration_seconds" is null or "lesson_video_positions"."duration_seconds" between 1 and 86400)
);
--> statement-breakpoint
ALTER TABLE "lesson_video_positions" ADD CONSTRAINT "lesson_video_positions_enrollment_id_course_enrollments_id_fk" FOREIGN KEY ("enrollment_id") REFERENCES "public"."course_enrollments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lesson_video_positions" ADD CONSTRAINT "lesson_video_positions_lesson_id_course_lessons_id_fk" FOREIGN KEY ("lesson_id") REFERENCES "public"."course_lessons"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lesson_video_positions" ADD CONSTRAINT "lesson_video_positions_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;