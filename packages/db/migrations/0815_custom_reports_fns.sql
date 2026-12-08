-- Custom reports (docs/REPORTING.md "Custom reports"): saved report definitions for a client account. The numbers are
-- counted by @asr/core custom-reports as the viewer (row-level security), so nothing but the definition is stored.
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.custom_reports FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.custom_reports FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.custom_reports ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.custom_reports FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.custom_reports TO authenticated;
--> statement-breakpoint
-- Everyone with Reporting sees the account's reports and saves their own.
CREATE POLICY custom_reports_select ON public.custom_reports FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'reporting'));
--> statement-breakpoint
CREATE POLICY custom_reports_insert ON public.custom_reports FOR INSERT TO authenticated
  WITH CHECK (app.has_module(sub_account_id, 'reporting') AND created_by = (select auth.uid()));
--> statement-breakpoint
-- The person who made it, or an admin of the account, changes or deletes it.
CREATE POLICY custom_reports_update ON public.custom_reports FOR UPDATE TO authenticated
  USING (app.has_module(sub_account_id, 'reporting') AND (created_by = (select auth.uid()) OR app.can_manage_sub_account(sub_account_id)))
  WITH CHECK (app.has_module(sub_account_id, 'reporting') AND (created_by = (select auth.uid()) OR app.can_manage_sub_account(sub_account_id)));
--> statement-breakpoint
CREATE POLICY custom_reports_delete ON public.custom_reports FOR DELETE TO authenticated
  USING (app.has_module(sub_account_id, 'reporting') AND (created_by = (select auth.uid()) OR app.can_manage_sub_account(sub_account_id)));
