CREATE TABLE "meta_ads_custom_metrics" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"owner_id" uuid,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"formula" text NOT NULL,
	"format" text DEFAULT 'count' NOT NULL,
	"lower_is_better" boolean DEFAULT false NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "meta_ads_custom_metrics_key_check" CHECK ("meta_ads_custom_metrics"."key" ~ '^cm_[a-z0-9]{6,16}$'),
	CONSTRAINT "meta_ads_custom_metrics_name_check" CHECK (length(btrim("meta_ads_custom_metrics"."name")) between 1 and 60),
	CONSTRAINT "meta_ads_custom_metrics_formula_check" CHECK (length(btrim("meta_ads_custom_metrics"."formula")) between 1 and 500),
	CONSTRAINT "meta_ads_custom_metrics_format_check" CHECK ("meta_ads_custom_metrics"."format" in ('money', 'crm_money', 'count', 'decimal', 'percent', 'roas')),
	CONSTRAINT "meta_ads_custom_metrics_description_check" CHECK (length("meta_ads_custom_metrics"."description") <= 200)
);
--> statement-breakpoint
ALTER TABLE "meta_ads_custom_metrics" ADD CONSTRAINT "meta_ads_custom_metrics_owner_id_profiles_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meta_ads_custom_metrics" ADD CONSTRAINT "meta_ads_custom_metrics_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meta_ads_custom_metrics" ADD CONSTRAINT "meta_ads_custom_metrics_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "meta_ads_custom_metrics_sub_account_idx" ON "meta_ads_custom_metrics" USING btree ("sub_account_id");--> statement-breakpoint
CREATE INDEX "meta_ads_custom_metrics_agency_idx" ON "meta_ads_custom_metrics" USING btree ("agency_id");--> statement-breakpoint
CREATE UNIQUE INDEX "meta_ads_custom_metrics_key" ON "meta_ads_custom_metrics" USING btree ("sub_account_id","key");--> statement-breakpoint
-- Custom formula metrics for Meta Ads (docs/META_ADS.md "Custom metrics"): shared with the account's team (owner_id
-- null; changing those needs "Connect and change Meta Ads") or kept for one person (theirs only). Read and written as
-- the person (RLS); anon gets nothing.
ALTER TABLE public.meta_ads_custom_metrics ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.meta_ads_custom_metrics FROM anon;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.meta_ads_custom_metrics TO authenticated;
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.meta_ads_custom_metrics FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.meta_ads_custom_metrics FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE POLICY meta_ads_custom_metrics_select ON public.meta_ads_custom_metrics FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'meta_ads') AND (owner_id IS NULL OR owner_id = auth.uid()));
--> statement-breakpoint
CREATE POLICY meta_ads_custom_metrics_insert ON public.meta_ads_custom_metrics FOR INSERT TO authenticated
  WITH CHECK (
    app.has_module(sub_account_id, 'meta_ads')
    AND (created_by IS NULL OR created_by = auth.uid())
    AND (owner_id = auth.uid() OR (owner_id IS NULL AND app.can(sub_account_id, 'meta_ads.manage')))
  );
--> statement-breakpoint
CREATE POLICY meta_ads_custom_metrics_update ON public.meta_ads_custom_metrics FOR UPDATE TO authenticated
  USING (app.has_module(sub_account_id, 'meta_ads') AND (owner_id = auth.uid() OR (owner_id IS NULL AND app.can(sub_account_id, 'meta_ads.manage'))))
  WITH CHECK (app.has_module(sub_account_id, 'meta_ads') AND (owner_id = auth.uid() OR (owner_id IS NULL AND app.can(sub_account_id, 'meta_ads.manage'))));
--> statement-breakpoint
CREATE POLICY meta_ads_custom_metrics_delete ON public.meta_ads_custom_metrics FOR DELETE TO authenticated
  USING (app.has_module(sub_account_id, 'meta_ads') AND (owner_id = auth.uid() OR (owner_id IS NULL AND app.can(sub_account_id, 'meta_ads.manage'))));
