CREATE TABLE "reputation_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"channel" text NOT NULL,
	"token" text NOT NULL,
	"sent_by" uuid,
	"opened_at" timestamp with time zone,
	"rating" smallint,
	"feedback" text,
	"rated_at" timestamp with time zone,
	"review_clicked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reputation_requests_token_key" UNIQUE("token"),
	CONSTRAINT "reputation_requests_channel_check" CHECK ("reputation_requests"."channel" in ('email', 'whatsapp', 'whatsapp_qr')),
	CONSTRAINT "reputation_requests_token_check" CHECK (char_length("reputation_requests"."token") between 20 and 64),
	CONSTRAINT "reputation_requests_rating_check" CHECK ("reputation_requests"."rating" is null or "reputation_requests"."rating" between 1 and 5),
	CONSTRAINT "reputation_requests_feedback_check" CHECK ("reputation_requests"."feedback" is null or char_length("reputation_requests"."feedback") <= 2000)
);
--> statement-breakpoint
CREATE TABLE "reputation_settings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"review_url" text,
	"message" text,
	"email_subject" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "reputation_settings_sub_account_key" UNIQUE("sub_account_id"),
	CONSTRAINT "reputation_settings_url_check" CHECK ("reputation_settings"."review_url" is null or ("reputation_settings"."review_url" ~ '^https://[^[:space:]"<>]+$' and length("reputation_settings"."review_url") <= 1000)),
	CONSTRAINT "reputation_settings_message_check" CHECK ("reputation_settings"."message" is null or char_length("reputation_settings"."message") <= 1000),
	CONSTRAINT "reputation_settings_subject_check" CHECK ("reputation_settings"."email_subject" is null or char_length("reputation_settings"."email_subject") <= 200)
);
--> statement-breakpoint
ALTER TABLE "reputation_requests" ADD CONSTRAINT "reputation_requests_sent_by_profiles_id_fk" FOREIGN KEY ("sent_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reputation_requests" ADD CONSTRAINT "reputation_requests_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reputation_requests" ADD CONSTRAINT "reputation_requests_contact_fk" FOREIGN KEY ("contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reputation_settings" ADD CONSTRAINT "reputation_settings_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "reputation_requests_sub_account_idx" ON "reputation_requests" USING btree ("sub_account_id","created_at");--> statement-breakpoint
CREATE INDEX "reputation_requests_contact_idx" ON "reputation_requests" USING btree ("contact_id","created_at");