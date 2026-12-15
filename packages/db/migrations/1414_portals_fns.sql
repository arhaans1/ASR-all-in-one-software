-- Member portals (1413, docs/MULTI-PORTAL.md): row-level security like portal_settings (0946). Read with Courses or
-- Community; added, renamed and archived by account admins. Additive: a new table's policies and triggers.

ALTER TABLE public.portals ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY portals_select ON public.portals FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'courses') OR app.has_module(sub_account_id, 'community'));
--> statement-breakpoint
CREATE POLICY portals_write ON public.portals FOR ALL TO authenticated
  USING ((app.has_module(sub_account_id, 'courses') OR app.has_module(sub_account_id, 'community')) AND app.can_manage_sub_account(sub_account_id))
  WITH CHECK ((app.has_module(sub_account_id, 'courses') OR app.has_module(sub_account_id, 'community')) AND app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
REVOKE ALL ON public.portals FROM anon;
--> statement-breakpoint
REVOKE TRUNCATE ON public.portals FROM authenticated;
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.portals FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.portals FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
