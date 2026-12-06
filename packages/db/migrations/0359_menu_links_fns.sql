-- Custom menu links an agency adds to its client accounts' sidebars (docs/HIERARCHY.md "Custom menu links").
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.agency_menu_links FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.agency_menu_links FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
-- A link stays with its agency, and only lists that agency's own client accounts (at least one when it's not for all).
CREATE FUNCTION app.agency_menu_link_check() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.agency_id <> OLD.agency_id THEN
    RAISE EXCEPTION 'a menu link stays with its agency' USING ERRCODE = '42501';
  END IF;
  IF NEW.sub_account_ids IS NOT NULL THEN
    SELECT array_agg(DISTINCT x) INTO NEW.sub_account_ids FROM unnest(NEW.sub_account_ids) x WHERE x IS NOT NULL;
    IF NEW.sub_account_ids IS NULL OR EXISTS (
      SELECT 1 FROM unnest(NEW.sub_account_ids) x
      WHERE NOT EXISTS (SELECT 1 FROM public.sub_accounts s WHERE s.id = x AND s.agency_id = NEW.agency_id)
    ) THEN
      RAISE EXCEPTION 'pick client accounts of this agency' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.agency_menu_link_check() FROM public;
--> statement-breakpoint
CREATE TRIGGER menu_link_check BEFORE INSERT OR UPDATE ON public.agency_menu_links FOR EACH ROW EXECUTE FUNCTION app.agency_menu_link_check();
--> statement-breakpoint
ALTER TABLE public.agency_menu_links ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- The agency's team sees them all; a client account's people see the ones for all accounts and the ones listing an
-- account they can open (never another client's). Whoever manages white-label (owners) adds, edits and removes them.
CREATE POLICY agency_menu_links_select ON public.agency_menu_links FOR SELECT TO authenticated
  USING (
    app.is_agency_member(agency_id)
    OR (sub_account_ids IS NULL AND app.has_sub_account_in_agency(agency_id))
    OR EXISTS (SELECT 1 FROM unnest(sub_account_ids) x(id) WHERE app.can_access_sub_account(x.id))
  );
--> statement-breakpoint
CREATE POLICY agency_menu_links_insert ON public.agency_menu_links FOR INSERT TO authenticated
  WITH CHECK (app.can_agency(agency_id, 'white_label.manage'));
--> statement-breakpoint
CREATE POLICY agency_menu_links_update ON public.agency_menu_links FOR UPDATE TO authenticated
  USING (app.can_agency(agency_id, 'white_label.manage')) WITH CHECK (app.can_agency(agency_id, 'white_label.manage'));
--> statement-breakpoint
CREATE POLICY agency_menu_links_delete ON public.agency_menu_links FOR DELETE TO authenticated
  USING (app.can_agency(agency_id, 'white_label.manage'));
--> statement-breakpoint
REVOKE TRUNCATE ON public.agency_menu_links FROM anon, authenticated;
--> statement-breakpoint
REVOKE ALL ON public.agency_menu_links FROM anon;
