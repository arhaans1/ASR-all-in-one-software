CREATE TABLE "member_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"bio" text,
	"link" text,
	"notify_replies" boolean DEFAULT true NOT NULL,
	"notify_announcements" boolean DEFAULT true NOT NULL,
	"last_reply_email_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "member_profiles_contact_key" UNIQUE("contact_id"),
	CONSTRAINT "member_profiles_bio_check" CHECK (length("member_profiles"."bio") <= 500),
	CONSTRAINT "member_profiles_link_check" CHECK ("member_profiles"."link" ~ '^https?://' and length("member_profiles"."link") <= 300)
);
--> statement-breakpoint
ALTER TABLE "member_profiles" ADD CONSTRAINT "member_profiles_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;