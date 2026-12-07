-- Unlock a course at a community level (docs/COURSES.md "Unlock at a level").
ALTER TABLE "courses" ADD COLUMN "unlock_level" integer;--> statement-breakpoint
ALTER TABLE "courses" ADD CONSTRAINT "courses_unlock_level_check" CHECK ("courses"."unlock_level" is null or "courses"."unlock_level" between 2 and 9);