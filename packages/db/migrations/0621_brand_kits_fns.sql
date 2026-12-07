-- Brand kit (docs/BRAND-KIT.md). Everyone in the account reads it (page, form and email editors and the AI writers
-- start from it); people who can change the account's settings change it.

ALTER TABLE public.brand_kits ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.brand_kits FROM anon;
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON public.brand_kits FROM authenticated;
--> statement-breakpoint
CREATE POLICY brand_kits_select ON public.brand_kits FOR SELECT TO authenticated
  USING (app.can_access_sub_account(sub_account_id));
--> statement-breakpoint
CREATE POLICY brand_kits_insert ON public.brand_kits FOR INSERT TO authenticated
  WITH CHECK (app.can(sub_account_id, 'settings.edit'));
--> statement-breakpoint
CREATE POLICY brand_kits_update ON public.brand_kits FOR UPDATE TO authenticated
  USING (app.can(sub_account_id, 'settings.edit')) WITH CHECK (app.can(sub_account_id, 'settings.edit'));
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.brand_kits FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE ON public.brand_kits FOR EACH ROW EXECUTE FUNCTION app.audit_row();
