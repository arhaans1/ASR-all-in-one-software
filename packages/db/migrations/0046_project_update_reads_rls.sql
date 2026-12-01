-- Each person's "last opened the updates inbox" time. Only they can see or change it.
ALTER TABLE public.project_update_reads ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR DELETE ON public.project_update_reads FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE POLICY project_update_reads_own ON public.project_update_reads FOR ALL TO authenticated
  USING (user_id = (SELECT auth.uid()) AND (app.has_module(sub_account_id, 'onboarding') OR app.has_module(sub_account_id, 'projects')))
  WITH CHECK (user_id = (SELECT auth.uid()) AND (app.has_module(sub_account_id, 'onboarding') OR app.has_module(sub_account_id, 'projects')));
