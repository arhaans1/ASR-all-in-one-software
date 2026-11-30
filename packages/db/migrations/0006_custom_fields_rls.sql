-- Custom field definitions: anyone with the Contacts module can read them (to fill them in);
-- only managers (sub-account admins, agency staff, super admin) can change them.

CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.custom_field_definitions
FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.custom_field_definitions
FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.custom_field_definitions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY custom_fields_select ON public.custom_field_definitions FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'contacts'));
--> statement-breakpoint
CREATE POLICY custom_fields_write ON public.custom_field_definitions FOR ALL TO authenticated
  USING (app.can_manage_sub_account(sub_account_id))
  WITH CHECK (app.can_manage_sub_account(sub_account_id));
