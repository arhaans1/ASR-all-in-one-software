CREATE TABLE "agency_alert_settings" (
	"agency_id" uuid PRIMARY KEY NOT NULL,
	"emails" text[] DEFAULT '{}'::text[] NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agency_alert_settings_emails_check" CHECK (cardinality("agency_alert_settings"."emails") <= 10)
);
--> statement-breakpoint
ALTER TABLE "team_notifications" DROP CONSTRAINT "team_notifications_kind_check";--> statement-breakpoint
ALTER TABLE "client_intake" ADD COLUMN "alert_due" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "agency_alert_settings" ADD CONSTRAINT "agency_alert_settings_agency_id_agencies_id_fk" FOREIGN KEY ("agency_id") REFERENCES "public"."agencies"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "client_intake_alert_due_idx" ON "client_intake" USING btree ("sub_account_id") WHERE "client_intake"."alert_due";--> statement-breakpoint
ALTER TABLE "team_notifications" ADD CONSTRAINT "team_notifications_kind_check" CHECK ("team_notifications"."kind" in ('whatsapp_qr_unlinked', 'social_post_failed', 'social_approval_requested', 'social_approval_decided', 'note_mention', 'doc_mention', 'doc_comment', 'assignment_submitted', 'onboarding_complete', 'intake_submitted'));