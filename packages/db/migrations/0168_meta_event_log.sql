CREATE TABLE "meta_event_log" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"dataset_id" uuid,
	"workflow_id" uuid,
	"step_id" text,
	"contact_id" uuid,
	"enrollment_id" uuid,
	"source" text NOT NULL,
	"event_name" text NOT NULL,
	"event_id" text,
	"action_source" text,
	"status" text NOT NULL,
	"test" boolean DEFAULT false NOT NULL,
	"http_status" integer,
	"events_received" integer,
	"fbtrace_id" text,
	"error" text,
	"match_keys" text[] DEFAULT '{}'::text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "meta_event_log_source_check" CHECK ("meta_event_log"."source" in ('workflow', 'auto', 'browser_relay')),
	CONSTRAINT "meta_event_log_status_check" CHECK ("meta_event_log"."status" in ('sent', 'failed', 'skipped')),
	CONSTRAINT "meta_event_log_error_check" CHECK ("meta_event_log"."error" is null or char_length("meta_event_log"."error") <= 500)
);
--> statement-breakpoint
ALTER TABLE "meta_event_log" ADD CONSTRAINT "meta_event_log_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "meta_event_log_dataset_idx" ON "meta_event_log" USING btree ("dataset_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "meta_event_log_contact_idx" ON "meta_event_log" USING btree ("contact_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "meta_event_log_enrollment_idx" ON "meta_event_log" USING btree ("enrollment_id","step_id");--> statement-breakpoint
CREATE INDEX "meta_event_log_created_idx" ON "meta_event_log" USING btree ("created_at");