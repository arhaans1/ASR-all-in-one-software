-- Custom object records linked to deals and companies (docs/CONTACTS.md "Custom objects"; GoHighLevel's associations).
-- Like the links to contacts: everyone with Contacts sees a link only when they can also see the deal or company
-- (the opportunities / companies policies apply in the subquery, so a link to a deal needs the Opportunities module and
-- the person's deal scope); linking and unlinking follow "Edit contacts".

CREATE TRIGGER audit AFTER INSERT OR DELETE ON public.custom_object_record_deals FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR DELETE ON public.custom_object_record_companies FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint

ALTER TABLE public.custom_object_record_deals ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY custom_object_record_deals_select ON public.custom_object_record_deals FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'contacts')
    AND EXISTS (SELECT 1 FROM public.opportunities o WHERE o.id = opportunity_id));
--> statement-breakpoint
CREATE POLICY custom_object_record_deals_insert ON public.custom_object_record_deals FOR INSERT TO authenticated
  WITH CHECK (app.has_module(sub_account_id, 'contacts') AND app.can(sub_account_id, 'contacts.edit')
    AND EXISTS (SELECT 1 FROM public.opportunities o WHERE o.id = opportunity_id));
--> statement-breakpoint
CREATE POLICY custom_object_record_deals_delete ON public.custom_object_record_deals FOR DELETE TO authenticated
  USING (app.has_module(sub_account_id, 'contacts') AND app.can(sub_account_id, 'contacts.edit')
    AND EXISTS (SELECT 1 FROM public.opportunities o WHERE o.id = opportunity_id));
--> statement-breakpoint
REVOKE ALL ON public.custom_object_record_deals FROM anon;
--> statement-breakpoint

ALTER TABLE public.custom_object_record_companies ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY custom_object_record_companies_select ON public.custom_object_record_companies FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'contacts')
    AND EXISTS (SELECT 1 FROM public.companies c WHERE c.id = company_id));
--> statement-breakpoint
CREATE POLICY custom_object_record_companies_insert ON public.custom_object_record_companies FOR INSERT TO authenticated
  WITH CHECK (app.has_module(sub_account_id, 'contacts') AND app.can(sub_account_id, 'contacts.edit')
    AND EXISTS (SELECT 1 FROM public.companies c WHERE c.id = company_id));
--> statement-breakpoint
CREATE POLICY custom_object_record_companies_delete ON public.custom_object_record_companies FOR DELETE TO authenticated
  USING (app.has_module(sub_account_id, 'contacts') AND app.can(sub_account_id, 'contacts.edit')
    AND EXISTS (SELECT 1 FROM public.companies c WHERE c.id = company_id));
--> statement-breakpoint
REVOKE ALL ON public.custom_object_record_companies FROM anon;
