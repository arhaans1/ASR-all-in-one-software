CREATE TABLE "snapshot_copies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"snapshot_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"source_id" uuid NOT NULL,
	"copy_id" uuid NOT NULL,
	"copy_hash" text NOT NULL,
	"version" integer NOT NULL,
	"copied_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "snapshot_copies_source_key" UNIQUE("sub_account_id","snapshot_id","kind","source_id"),
	CONSTRAINT "snapshot_copies_kind_check" CHECK ("snapshot_copies"."kind" in ('custom_field_definitions', 'custom_values', 'pipelines', 'pipeline_stages', 'forms', 'pages', 'workflows', 'funnels', 'funnel_steps'))
);
--> statement-breakpoint
ALTER TABLE "snapshots" ADD COLUMN "version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "snapshots" ADD COLUMN "refreshed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "snapshot_copies" ADD CONSTRAINT "snapshot_copies_snapshot_id_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."snapshots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "snapshot_copies" ADD CONSTRAINT "snapshot_copies_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "snapshot_copies_snapshot_idx" ON "snapshot_copies" USING btree ("snapshot_id");