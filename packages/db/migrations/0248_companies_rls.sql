-- Companies (docs/CONTACTS.md "Companies"): businesses that contacts work at, under the Contacts module. Everyone
-- with Contacts sees the account's companies; adding, changing and deleting one follow the contacts permissions.

ALTER TABLE public.contacts ADD CONSTRAINT contacts_company_fk FOREIGN KEY (company_id, sub_account_id)
  REFERENCES public.companies (id, sub_account_id) ON DELETE SET NULL (company_id);
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.companies FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.companies FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
ALTER TABLE public.companies ALTER COLUMN owner_user_id SET DEFAULT auth.uid();
--> statement-breakpoint

ALTER TABLE public.companies ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY companies_select ON public.companies FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'contacts'));
--> statement-breakpoint
CREATE POLICY companies_insert ON public.companies FOR INSERT TO authenticated
  WITH CHECK (app.has_module(sub_account_id, 'contacts') AND app.can(sub_account_id, 'contacts.create'));
--> statement-breakpoint
CREATE POLICY companies_update ON public.companies FOR UPDATE TO authenticated
  USING (app.has_module(sub_account_id, 'contacts') AND app.can(sub_account_id, 'contacts.edit'))
  WITH CHECK (app.has_module(sub_account_id, 'contacts') AND app.can(sub_account_id, 'contacts.edit'));
--> statement-breakpoint
CREATE POLICY companies_delete ON public.companies FOR DELETE TO authenticated
  USING (app.has_module(sub_account_id, 'contacts') AND app.can(sub_account_id, 'contacts.delete'));
--> statement-breakpoint
REVOKE ALL ON public.companies FROM anon;
--> statement-breakpoint

-- A contact's company: linking one sets the company name; typing a company name (the team, forms, imports, merges)
-- links the account's company of that name, or unlinks when there's none.
CREATE FUNCTION app.contact_company_sync() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.company_id IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.company_id IS DISTINCT FROM OLD.company_id) THEN
    SELECT co.name INTO NEW.company_name FROM public.companies co WHERE co.id = NEW.company_id AND co.sub_account_id = NEW.sub_account_id;
  ELSIF TG_OP = 'INSERT' OR NEW.company_name IS DISTINCT FROM OLD.company_name THEN
    NEW.company_id := CASE WHEN nullif(btrim(NEW.company_name), '') IS NULL THEN NULL ELSE (
      SELECT co.id FROM public.companies co
      WHERE co.sub_account_id = NEW.sub_account_id AND lower(btrim(co.name)) = lower(btrim(NEW.company_name))) END;
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.contact_company_sync() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER contact_company_sync BEFORE INSERT OR UPDATE OF company_id, company_name ON public.contacts
  FOR EACH ROW EXECUTE FUNCTION app.contact_company_sync();
--> statement-breakpoint

-- A new company picks up the contacts already carrying its name; a renamed one takes its contacts' company name with it.
CREATE FUNCTION app.company_contacts_sync() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    UPDATE public.contacts c SET company_id = NEW.id
    WHERE c.sub_account_id = NEW.sub_account_id AND c.company_id IS NULL AND lower(btrim(c.company_name)) = lower(btrim(NEW.name));
  ELSIF NEW.name IS DISTINCT FROM OLD.name THEN
    UPDATE public.contacts c SET company_name = NEW.name, company_id = NEW.id WHERE c.company_id = NEW.id;
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.company_contacts_sync() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER company_contacts_sync AFTER INSERT OR UPDATE OF name ON public.companies
  FOR EACH ROW EXECUTE FUNCTION app.company_contacts_sync();
