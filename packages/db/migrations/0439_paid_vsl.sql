CREATE TABLE "vsl_watch_progress" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"page_id" uuid NOT NULL,
	"contact_id" uuid NOT NULL,
	"watched_seconds" integer DEFAULT 0 NOT NULL,
	"position_seconds" integer DEFAULT 0 NOT NULL,
	"last_beat_at" timestamp with time zone DEFAULT now() NOT NULL,
	"unlocked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vsl_watch_progress_page_contact_key" UNIQUE("page_id","contact_id"),
	CONSTRAINT "vsl_watch_progress_seconds_check" CHECK ("vsl_watch_progress"."watched_seconds" >= 0 and "vsl_watch_progress"."position_seconds" >= 0)
);
--> statement-breakpoint
ALTER TABLE "funnels" DROP CONSTRAINT "funnels_type_check";--> statement-breakpoint
ALTER TABLE "vsl_watch_progress" ADD CONSTRAINT "vsl_watch_progress_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vsl_watch_progress" ADD CONSTRAINT "vsl_watch_progress_page_fk" FOREIGN KEY ("page_id","sub_account_id") REFERENCES "public"."pages"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vsl_watch_progress" ADD CONSTRAINT "vsl_watch_progress_contact_fk" FOREIGN KEY ("contact_id","sub_account_id") REFERENCES "public"."contacts"("id","sub_account_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "vsl_watch_progress_contact_idx" ON "vsl_watch_progress" USING btree ("contact_id");--> statement-breakpoint
ALTER TABLE "funnels" ADD CONSTRAINT "funnels_type_check" CHECK ("funnels"."type" in ('free_webinar', 'paid_webinar', 'long_form_call', 'vsl_call', 'paid_vsl_call', 'cam', 'lead_magnet', 'lead_gen', 'blank'));