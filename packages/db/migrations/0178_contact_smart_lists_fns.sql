-- Smart lists (saved contact filters): everyone with the contacts module sees them; saving, renaming and
-- deleting one needs "Edit contacts".
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.contact_smart_lists FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.contact_smart_lists FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.contact_smart_lists ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY contact_smart_lists_select ON public.contact_smart_lists FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'contacts'));
--> statement-breakpoint
CREATE POLICY contact_smart_lists_write ON public.contact_smart_lists FOR ALL TO authenticated
  USING (app.can(sub_account_id, 'contacts.edit')) WITH CHECK (app.can(sub_account_id, 'contacts.edit'));
--> statement-breakpoint
REVOKE ALL ON public.contact_smart_lists FROM anon;
--> statement-breakpoint

-- "Add to automation" from the contacts list: starts an active automation for the chosen contacts (those
-- the person can see), whatever its trigger. Contacts already in a live run of it are skipped. Needs the
-- contacts module and "Edit automations". Returns how many were added.
CREATE FUNCTION app.enroll_contacts_manually(p_workflow_id uuid, p_contact_ids uuid[]) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE w record; v_n integer;
BEGIN
  SELECT id, agency_id, sub_account_id, status INTO w FROM public.workflows WHERE id = p_workflow_id;
  IF w.id IS NULL OR NOT app.has_module(w.sub_account_id, 'contacts') OR NOT app.can(w.sub_account_id, 'automations.edit') THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF w.status <> 'active' THEN
    RAISE EXCEPTION 'turn the automation on first' USING ERRCODE = '22023';
  END IF;
  IF coalesce(cardinality(p_contact_ids), 0) > 5000 THEN
    RAISE EXCEPTION 'add up to 5,000 contacts at a time' USING ERRCODE = '22023';
  END IF;
  WITH picked AS (
    SELECT c.id FROM public.contacts c
    WHERE c.sub_account_id = w.sub_account_id AND c.id = ANY (p_contact_ids) AND app.contact_in_scope(c.sub_account_id, c.id)
  ), ins AS (
    INSERT INTO public.workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id)
    SELECT w.agency_id, w.sub_account_id, w.id, p.id FROM picked p
    ON CONFLICT (workflow_id, contact_id) WHERE status = 'active' DO NOTHING
    RETURNING id, contact_id
  ), ev AS (
    INSERT INTO public.workflow_events (agency_id, sub_account_id, workflow_id, enrollment_id, contact_id, kind, detail)
    SELECT w.agency_id, w.sub_account_id, w.id, ins.id, ins.contact_id, 'enrolled', 'manual' FROM ins
    RETURNING 1
  )
  SELECT count(*)::int INTO v_n FROM ev;
  RETURN v_n;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.enroll_contacts_manually(uuid, uuid[]) FROM PUBLIC, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.enroll_contacts_manually(uuid, uuid[]) TO authenticated;
