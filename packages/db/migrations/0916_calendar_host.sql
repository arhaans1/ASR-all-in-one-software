ALTER TABLE "calendars" ADD COLUMN "host_name" text;--> statement-breakpoint
ALTER TABLE "calendars" ADD COLUMN "host_photo_url" text;--> statement-breakpoint
ALTER TABLE "appointments" ADD COLUMN "after_url" text;--> statement-breakpoint
ALTER TABLE "calendars" ADD CONSTRAINT "calendars_host_check" CHECK (("calendars"."host_name" is null or char_length("calendars"."host_name") <= 120) and ("calendars"."host_photo_url" is null or ("calendars"."host_photo_url" ~* '^https://' and char_length("calendars"."host_photo_url") <= 1000)));
