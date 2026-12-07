-- Drip on a date and lessons in order (docs/COURSES.md "Drip"): course_modules.drip_on opens a module on a date in the
-- account's time zone; courses.lessons_in_order opens each lesson once the ones before it are complete.
ALTER TABLE "course_modules" ADD COLUMN "drip_on" date;--> statement-breakpoint
ALTER TABLE "courses" ADD COLUMN "lessons_in_order" boolean DEFAULT false NOT NULL;