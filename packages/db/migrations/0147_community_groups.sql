ALTER TABLE "communities" ADD COLUMN "kind" text DEFAULT 'group' NOT NULL;--> statement-breakpoint
ALTER TABLE "communities" ADD COLUMN "course_id" uuid;--> statement-breakpoint
ALTER TABLE "communities" ADD COLUMN "cover_image_url" text;--> statement-breakpoint
ALTER TABLE "communities" ADD COLUMN "position" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "communities_general_key" ON "communities" USING btree ("sub_account_id") WHERE kind = 'general';--> statement-breakpoint
CREATE UNIQUE INDEX "communities_course_key" ON "communities" USING btree ("course_id") WHERE course_id is not null;--> statement-breakpoint
ALTER TABLE "communities" ADD CONSTRAINT "communities_kind_check" CHECK ("communities"."kind" = 'group' or ("communities"."kind" = 'general' and "communities"."course_id" is null));