CREATE TABLE "calendar_members" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"calendar_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"priority" integer DEFAULT 2 NOT NULL,
	"weekly_hours" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "calendar_members_calendar_user_key" UNIQUE("calendar_id","user_id"),
	CONSTRAINT "calendar_members_priority_check" CHECK ("calendar_members"."priority" between 1 and 3)
);
--> statement-breakpoint
ALTER TABLE "appointments" ADD COLUMN "assigned_user_id" uuid;--> statement-breakpoint
ALTER TABLE "calendars" ADD COLUMN "kind" text DEFAULT 'single' NOT NULL;--> statement-breakpoint
ALTER TABLE "calendars" ADD COLUMN "distribution" text DEFAULT 'availability' NOT NULL;--> statement-breakpoint
ALTER TABLE "calendar_members" ADD CONSTRAINT "calendar_members_user_id_profiles_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_members" ADD CONSTRAINT "calendar_members_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_members" ADD CONSTRAINT "calendar_members_calendar_fk" FOREIGN KEY ("calendar_id","sub_account_id") REFERENCES "public"."calendars"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "calendar_members_user_idx" ON "calendar_members" USING btree ("user_id");--> statement-breakpoint
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_assigned_user_id_profiles_id_fk" FOREIGN KEY ("assigned_user_id") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "appointments_assigned_time_idx" ON "appointments" USING btree ("assigned_user_id","starts_at");--> statement-breakpoint
ALTER TABLE "calendars" ADD CONSTRAINT "calendars_kind_check" CHECK ("calendars"."kind" in ('single', 'round_robin'));--> statement-breakpoint
ALTER TABLE "calendars" ADD CONSTRAINT "calendars_distribution_check" CHECK ("calendars"."distribution" in ('availability', 'equal'));