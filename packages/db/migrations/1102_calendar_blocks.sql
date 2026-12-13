CREATE TABLE "calendar_blocks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"calendar_id" uuid,
	"user_id" uuid,
	"title" text,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "calendar_blocks_target_check" CHECK (("calendar_blocks"."calendar_id" is null) <> ("calendar_blocks"."user_id" is null)),
	CONSTRAINT "calendar_blocks_time_check" CHECK ("calendar_blocks"."ends_at" > "calendar_blocks"."starts_at" and "calendar_blocks"."ends_at" - "calendar_blocks"."starts_at" <= interval '31 days'),
	CONSTRAINT "calendar_blocks_title_check" CHECK ("calendar_blocks"."title" is null or char_length("calendar_blocks"."title") <= 120)
);
--> statement-breakpoint
ALTER TABLE "calendar_blocks" ADD CONSTRAINT "calendar_blocks_user_id_profiles_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_blocks" ADD CONSTRAINT "calendar_blocks_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "calendar_blocks" ADD CONSTRAINT "calendar_blocks_calendar_fk" FOREIGN KEY ("calendar_id","sub_account_id") REFERENCES "public"."calendars"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "calendar_blocks_sub_account_idx" ON "calendar_blocks" USING btree ("sub_account_id","starts_at");--> statement-breakpoint
CREATE INDEX "calendar_blocks_calendar_idx" ON "calendar_blocks" USING btree ("calendar_id","starts_at");--> statement-breakpoint
CREATE INDEX "calendar_blocks_user_idx" ON "calendar_blocks" USING btree ("user_id","starts_at");