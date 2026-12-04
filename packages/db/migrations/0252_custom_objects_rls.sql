-- Custom objects (docs/CONTACTS.md "Custom objects"): record types an account defines, under the Contacts module.
-- Everyone with Contacts sees them; admins (who manage the account) define objects and their fields; records and their
-- links to contacts follow the contacts permissions.

CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.custom_objects FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.custom_objects FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.custom_object_records FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.custom_object_records FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR DELETE ON public.custom_object_record_contacts FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.custom_object_records ALTER COLUMN owner_user_id SET DEFAULT auth.uid();
--> statement-breakpoint

ALTER TABLE public.custom_objects ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY custom_objects_select ON public.custom_objects FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'contacts'));
--> statement-breakpoint
CREATE POLICY custom_objects_write ON public.custom_objects FOR ALL TO authenticated
  USING (app.has_module(sub_account_id, 'contacts') AND app.can_manage_sub_account(sub_account_id))
  WITH CHECK (app.has_module(sub_account_id, 'contacts') AND app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
REVOKE ALL ON public.custom_objects FROM anon;
--> statement-breakpoint

ALTER TABLE public.custom_object_records ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY custom_object_records_select ON public.custom_object_records FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'contacts'));
--> statement-breakpoint
CREATE POLICY custom_object_records_insert ON public.custom_object_records FOR INSERT TO authenticated
  WITH CHECK (app.has_module(sub_account_id, 'contacts') AND app.can(sub_account_id, 'contacts.create'));
--> statement-breakpoint
CREATE POLICY custom_object_records_update ON public.custom_object_records FOR UPDATE TO authenticated
  USING (app.has_module(sub_account_id, 'contacts') AND app.can(sub_account_id, 'contacts.edit'))
  WITH CHECK (app.has_module(sub_account_id, 'contacts') AND app.can(sub_account_id, 'contacts.edit'));
--> statement-breakpoint
CREATE POLICY custom_object_records_delete ON public.custom_object_records FOR DELETE TO authenticated
  USING (app.has_module(sub_account_id, 'contacts') AND app.can(sub_account_id, 'contacts.delete'));
--> statement-breakpoint
REVOKE ALL ON public.custom_object_records FROM anon;
--> statement-breakpoint

-- Links show, and can be made, only for contacts the person can see (the contacts policy applies in the subquery).
ALTER TABLE public.custom_object_record_contacts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY custom_object_record_contacts_select ON public.custom_object_record_contacts FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'contacts')
    AND EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = contact_id));
--> statement-breakpoint
CREATE POLICY custom_object_record_contacts_insert ON public.custom_object_record_contacts FOR INSERT TO authenticated
  WITH CHECK (app.has_module(sub_account_id, 'contacts') AND app.can(sub_account_id, 'contacts.edit')
    AND EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = contact_id));
--> statement-breakpoint
CREATE POLICY custom_object_record_contacts_delete ON public.custom_object_record_contacts FOR DELETE TO authenticated
  USING (app.has_module(sub_account_id, 'contacts') AND app.can(sub_account_id, 'contacts.edit')
    AND EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = contact_id));
--> statement-breakpoint
REVOKE ALL ON public.custom_object_record_contacts FROM anon;
