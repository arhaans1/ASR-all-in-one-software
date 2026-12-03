CREATE TABLE "meta_event_queue" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"dataset_id" uuid,
	"kind" text NOT NULL,
	"event_name" text NOT NULL,
	"record_type" text NOT NULL,
	"record_id" uuid NOT NULL,
	"contact_id" uuid,
	"event_id" text,
	"event_time" timestamp with time zone DEFAULT now() NOT NULL,
	"due_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"done_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "meta_event_queue_record_key" UNIQUE("record_type","record_id","event_name"),
	CONSTRAINT "meta_event_queue_kind_check" CHECK ("meta_event_queue"."kind" in ('lead', 'schedule', 'purchase', 'subscription', 'registration')),
	CONSTRAINT "meta_event_queue_record_check" CHECK ("meta_event_queue"."record_type" in ('form', 'site_form', 'appointment', 'order', 'subscription', 'webinar_registration')),
	CONSTRAINT "meta_event_queue_event_name_check" CHECK ("meta_event_queue"."event_name" ~ '^[A-Za-z][A-Za-z0-9_]{0,39}$')
);
--> statement-breakpoint
ALTER TABLE "site_tracking_settings" ADD COLUMN "auto_events" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "meta_event_queue" ADD CONSTRAINT "meta_event_queue_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "meta_event_queue_due_idx" ON "meta_event_queue" USING btree ("due_at") WHERE "meta_event_queue"."done_at" is null;--> statement-breakpoint
CREATE INDEX "meta_event_queue_done_idx" ON "meta_event_queue" USING btree ("done_at");--> statement-breakpoint
CREATE INDEX "meta_event_log_event_idx" ON "meta_event_log" USING btree ("dataset_id","event_name","event_id");