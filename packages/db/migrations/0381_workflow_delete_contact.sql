-- Automation step "Delete contact" (GHL's "Delete contact" action): app.workflow_delete_contact deletes the run's
-- contact for good and ends the run there. The run is marked completed and logged first, so the delete's
-- contact_deleted trigger (0303) cancels only the contact's other live runs. Returns 'deleted', or 'none' (the run
-- isn't live any more, or the contact is already gone).
CREATE FUNCTION app.workflow_delete_contact(p_id uuid, p_step int) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record;
BEGIN
  SELECT * INTO e FROM public.workflow_enrollments WHERE id = p_id AND status = 'active' FOR UPDATE;
  IF NOT FOUND THEN RETURN 'none'; END IF;
  PERFORM 1 FROM public.contacts WHERE id = e.contact_id AND sub_account_id = e.sub_account_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'none'; END IF;
  PERFORM app.advance_enrollment(p_id, p_step, 'completed', NULL, NULL, 'completed', 'Delete contact: done (the contact was deleted)');
  DELETE FROM public.contacts WHERE id = e.contact_id AND sub_account_id = e.sub_account_id;
  RETURN 'deleted';
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_delete_contact(uuid, int) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_delete_contact(uuid, int) TO app_service;
