CREATE TABLE "meta_ads_views" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"agency_id" uuid NOT NULL,
	"sub_account_id" uuid NOT NULL,
	"owner_id" uuid,
	"name" text NOT NULL,
	"cards" text[] DEFAULT '{}'::text[] NOT NULL,
	"columns" text[] DEFAULT '{}'::text[] NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"pinned" boolean DEFAULT false NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "meta_ads_views_name_check" CHECK (length(btrim("meta_ads_views"."name")) between 1 and 60),
	CONSTRAINT "meta_ads_views_cards_check" CHECK (cardinality("meta_ads_views"."cards") <= 16),
	CONSTRAINT "meta_ads_views_columns_check" CHECK (cardinality("meta_ads_views"."columns") <= 24)
);
--> statement-breakpoint
ALTER TABLE "meta_ads_views" ADD CONSTRAINT "meta_ads_views_owner_id_profiles_id_fk" FOREIGN KEY ("owner_id") REFERENCES "public"."profiles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meta_ads_views" ADD CONSTRAINT "meta_ads_views_created_by_profiles_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."profiles"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "meta_ads_views" ADD CONSTRAINT "meta_ads_views_sub_account_fk" FOREIGN KEY ("sub_account_id","agency_id") REFERENCES "public"."sub_accounts"("id","agency_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "meta_ads_views_sub_account_idx" ON "meta_ads_views" USING btree ("sub_account_id");--> statement-breakpoint
CREATE INDEX "meta_ads_views_agency_idx" ON "meta_ads_views" USING btree ("agency_id");--> statement-breakpoint
CREATE UNIQUE INDEX "meta_ads_views_shared_default_key" ON "meta_ads_views" USING btree ("sub_account_id") WHERE "meta_ads_views"."is_default" and "meta_ads_views"."owner_id" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "meta_ads_views_own_default_key" ON "meta_ads_views" USING btree ("sub_account_id","owner_id") WHERE "meta_ads_views"."is_default" and "meta_ads_views"."owner_id" is not null;--> statement-breakpoint
-- Saved Meta Ads views (docs/META_ADS.md "Metrics, cards and columns"): KPI cards and table columns, shared with the
-- account's team (owner_id null; changing those needs "Connect and change Meta Ads") or kept for one person (theirs
-- only). Read and written as the person (RLS); anon gets nothing.
ALTER TABLE public.meta_ads_views ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.meta_ads_views FROM anon;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.meta_ads_views TO authenticated;
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.meta_ads_views FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.meta_ads_views FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE POLICY meta_ads_views_select ON public.meta_ads_views FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'meta_ads') AND (owner_id IS NULL OR owner_id = auth.uid()));
--> statement-breakpoint
CREATE POLICY meta_ads_views_insert ON public.meta_ads_views FOR INSERT TO authenticated
  WITH CHECK (
    app.has_module(sub_account_id, 'meta_ads')
    AND (created_by IS NULL OR created_by = auth.uid())
    AND (owner_id = auth.uid() OR (owner_id IS NULL AND app.can(sub_account_id, 'meta_ads.manage')))
  );
--> statement-breakpoint
CREATE POLICY meta_ads_views_update ON public.meta_ads_views FOR UPDATE TO authenticated
  USING (app.has_module(sub_account_id, 'meta_ads') AND (owner_id = auth.uid() OR (owner_id IS NULL AND app.can(sub_account_id, 'meta_ads.manage'))))
  WITH CHECK (app.has_module(sub_account_id, 'meta_ads') AND (owner_id = auth.uid() OR (owner_id IS NULL AND app.can(sub_account_id, 'meta_ads.manage'))));
--> statement-breakpoint
CREATE POLICY meta_ads_views_delete ON public.meta_ads_views FOR DELETE TO authenticated
  USING (app.has_module(sub_account_id, 'meta_ads') AND (owner_id = auth.uid() OR (owner_id IS NULL AND app.can(sub_account_id, 'meta_ads.manage'))));
