-- Deal stage history for the pipeline report (docs/REPORTING.md "Pipeline"): a row each time a deal enters a stage.
CREATE TABLE "deal_stage_moves" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"opportunity_id" uuid NOT NULL,
	"pipeline_id" uuid NOT NULL,
	"from_stage_id" uuid,
	"stage_id" uuid NOT NULL,
	"moved_by" uuid,
	"moved_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "deal_stage_moves" ADD CONSTRAINT "deal_stage_moves_opportunity_id_opportunities_id_fk" FOREIGN KEY ("opportunity_id") REFERENCES "public"."opportunities"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deal_stage_moves" ADD CONSTRAINT "deal_stage_moves_moved_by_profiles_id_fk" FOREIGN KEY ("moved_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deal_stage_moves" ADD CONSTRAINT "deal_stage_moves_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "deal_stage_moves_pipeline_idx" ON "deal_stage_moves" USING btree ("pipeline_id","moved_at");--> statement-breakpoint
CREATE INDEX "deal_stage_moves_opportunity_idx" ON "deal_stage_moves" USING btree ("opportunity_id","moved_at");