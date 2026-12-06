-- Automation steps "Start another automation" and "End another automation" (GHL's "Add to workflow" /
-- "Remove from workflow"). Both run on the automations runner (app_service), keyed by the running enrollment,
-- and only touch automations of the same client account.

-- Starts the contact in another active automation of the account. The new run gets this run's context (e.g. the
-- comment that started it) and a depth counter, so automations that start each other stop after 5 hops.
-- Returns started | already (a run is live) | not_started (automations are locked) | inactive | missing | self | loop.
CREATE FUNCTION app.workflow_start_other(p_id uuid, p_workflow_id uuid) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  e record;
  w record;
  v_depth int;
  v_new uuid;
BEGIN
  SELECT * INTO e FROM public.workflow_enrollments WHERE id = p_id;
  IF NOT FOUND THEN RETURN 'missing'; END IF;
  IF p_workflow_id = e.workflow_id THEN RETURN 'self'; END IF;
  SELECT * INTO w FROM public.workflows WHERE id = p_workflow_id AND sub_account_id = e.sub_account_id;
  IF NOT FOUND THEN RETURN 'missing'; END IF;
  IF w.status <> 'active' THEN RETURN 'inactive'; END IF;
  v_depth := CASE WHEN coalesce(e.context ->> 'startDepth', '') ~ '^\d{1,3}$' THEN (e.context ->> 'startDepth')::int ELSE 0 END;
  IF v_depth >= 5 THEN RETURN 'loop'; END IF;

  INSERT INTO public.workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id, context)
  VALUES (e.agency_id, e.sub_account_id, w.id, e.contact_id,
    coalesce(e.context, '{}'::jsonb) || jsonb_build_object('startDepth', v_depth + 1, 'startedBy', e.workflow_id))
  ON CONFLICT (workflow_id, contact_id) WHERE status = 'active' DO NOTHING
  RETURNING id INTO v_new;

  IF v_new IS NULL THEN
    -- No row: a run is already live, or automations are locked for the account (skip_locked_enrollment).
    RETURN CASE WHEN EXISTS (SELECT 1 FROM public.workflow_enrollments x
                             WHERE x.workflow_id = w.id AND x.contact_id = e.contact_id AND x.status = 'active')
      THEN 'already' ELSE 'not_started' END;
  END IF;
  INSERT INTO public.workflow_events (agency_id, sub_account_id, workflow_id, enrollment_id, contact_id, kind, detail)
  SELECT e.agency_id, e.sub_account_id, w.id, v_new, e.contact_id, 'enrolled',
    left('Started by the automation “' || coalesce((SELECT name FROM public.workflows WHERE id = e.workflow_id), '') || '”', 300);
  RETURN 'started';
END; $$;
--> statement-breakpoint

-- Ends the contact's live runs of another automation of the account, or of every other automation when
-- p_workflow_id is NULL (never this run). Returns how many runs ended.
CREATE FUNCTION app.workflow_end_other(p_id uuid, p_workflow_id uuid) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  e record;
  v_n int;
BEGIN
  SELECT * INTO e FROM public.workflow_enrollments WHERE id = p_id;
  IF NOT FOUND THEN RETURN 0; END IF;
  WITH ended AS (
    UPDATE public.workflow_enrollments x SET status = 'cancelled'
    WHERE x.contact_id = e.contact_id AND x.sub_account_id = e.sub_account_id AND x.status = 'active'
      AND x.workflow_id <> e.workflow_id
      AND (p_workflow_id IS NULL OR x.workflow_id = p_workflow_id)
    RETURNING x.id, x.workflow_id, x.current_step
  ), ev AS (
    INSERT INTO public.workflow_events (agency_id, sub_account_id, workflow_id, enrollment_id, contact_id, step_index, kind, detail)
    SELECT e.agency_id, e.sub_account_id, ended.workflow_id, ended.id, e.contact_id, ended.current_step, 'cancelled',
      left('Ended by the automation “' || coalesce((SELECT name FROM public.workflows WHERE id = e.workflow_id), '') || '”', 300)
    FROM ended
    RETURNING 1
  )
  SELECT count(*)::int INTO v_n FROM ev;
  RETURN v_n;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_start_other(uuid, uuid), app.workflow_end_other(uuid, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_start_other(uuid, uuid), app.workflow_end_other(uuid, uuid) TO app_service;
