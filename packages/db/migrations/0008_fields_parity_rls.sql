-- Opportunity custom fields are readable by whoever can open Opportunities.
DROP POLICY custom_fields_select ON public.custom_field_definitions;
--> statement-breakpoint
CREATE POLICY custom_fields_select ON public.custom_field_definitions FOR SELECT TO authenticated
  USING (
    (object = 'contact' AND app.has_module(sub_account_id, 'contacts'))
    OR (object = 'opportunity' AND app.has_module(sub_account_id, 'opportunities'))
  );
--> statement-breakpoint

-- Custom values: everyone in the client account can read them (messages use them);
-- only managers change them.
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.custom_values
FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.custom_values
FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.custom_values ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY custom_values_select ON public.custom_values FOR SELECT TO authenticated
  USING (app.can_access_sub_account(sub_account_id));
--> statement-breakpoint
CREATE POLICY custom_values_write ON public.custom_values FOR ALL TO authenticated
  USING (app.can_manage_sub_account(sub_account_id))
  WITH CHECK (app.can_manage_sub_account(sub_account_id));
