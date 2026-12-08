-- Test runs of an automation (docs/AUTOMATIONS-MCP.md "Test run"; GHL's "Test workflow"): run it now for one contact,
-- even while it's a draft or paused, with waits skipped (the runner reads `context.test`). The actions are real.

CREATE FUNCTION app.test_workflow(p_workflow_id uuid, p_contact_id uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE w record; v_id uuid;
BEGIN
  SELECT id, agency_id, sub_account_id, status, steps INTO w FROM public.workflows WHERE id = p_workflow_id;
  IF w.id IS NULL OR NOT app.has_module(w.sub_account_id, 'contacts') OR NOT app.can(w.sub_account_id, 'automations.edit') THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF jsonb_array_length(coalesce(w.steps, '[]'::jsonb)) = 0 THEN
    RAISE EXCEPTION 'add at least one step first' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = p_contact_id AND c.sub_account_id = w.sub_account_id)
     OR NOT app.contact_in_scope(w.sub_account_id, p_contact_id) THEN
    RAISE EXCEPTION 'contact not found' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.workflow_enrollments e WHERE e.workflow_id = w.id AND e.contact_id = p_contact_id AND e.status = 'active') THEN
    RAISE EXCEPTION 'already in this automation' USING ERRCODE = '23505';
  END IF;
  INSERT INTO public.workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id, context)
  VALUES (w.agency_id, w.sub_account_id, w.id, p_contact_id, jsonb_build_object('test', true))
  RETURNING id INTO v_id;
  INSERT INTO public.workflow_events (agency_id, sub_account_id, workflow_id, enrollment_id, contact_id, kind, detail)
  VALUES (w.agency_id, w.sub_account_id, w.id, v_id, p_contact_id, 'enrolled', 'test run');
  RETURN v_id;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.test_workflow(uuid, uuid) FROM PUBLIC, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.test_workflow(uuid, uuid) TO authenticated;
--> statement-breakpoint

-- The runner's second claim: test runs of automations that aren't on (claim_due_enrollments takes the rest). Same
-- columns, same lease, same checks on the account and the Automations feature.
CREATE FUNCTION app.claim_test_enrollments(p_limit integer)
 RETURNS TABLE(id uuid, agency_id uuid, sub_account_id uuid, workflow_id uuid, contact_id uuid, current_step integer, steps jsonb, plan text, contact jsonb, location_name text, custom_values jsonb)
 LANGUAGE sql SECURITY DEFINER SET search_path TO ''
AS $function$
  WITH due AS (
    SELECT e.id FROM public.workflow_enrollments e
    JOIN public.workflows w ON w.id = e.workflow_id AND w.status <> 'active'
    JOIN public.sub_accounts s0 ON s0.id = e.sub_account_id AND s0.deleted_at IS NULL
    JOIN public.agencies a0 ON a0.id = e.agency_id AND a0.deleted_at IS NULL
    WHERE e.status = 'active' AND e.next_run_at <= now() AND e.context @> '{"test": true}'::jsonb
      AND app.feature_state(e.sub_account_id, 'automations') = 'enabled'
    ORDER BY e.next_run_at
    LIMIT least(greatest(p_limit, 1), 50)
    FOR UPDATE OF e SKIP LOCKED
  ), leased AS (
    UPDATE public.workflow_enrollments e SET next_run_at = now() + interval '5 minutes'
    FROM due WHERE e.id = due.id
    RETURNING e.*
  )
  SELECT l.id, l.agency_id, l.sub_account_id, l.workflow_id, l.contact_id, l.current_step, w.steps, a.plan,
    jsonb_build_object('first_name', c.first_name, 'last_name', c.last_name, 'email', c.email, 'phone', c.phone,
      'company_name', c.company_name, 'tags', to_jsonb(c.tags), 'custom_fields', c.custom_fields, 'unsubscribed', c.unsubscribed_at IS NOT NULL, 'dnd', to_jsonb(c.dnd_channels)),
    s.name,
    coalesce((SELECT jsonb_object_agg(v.key, v.value) FROM public.custom_values v WHERE v.sub_account_id = l.sub_account_id), '{}'::jsonb)
  FROM leased l
  JOIN public.sub_accounts s ON s.id = l.sub_account_id
  JOIN public.workflows w ON w.id = l.workflow_id
  JOIN public.agencies a ON a.id = l.agency_id
  JOIN public.contacts c ON c.id = l.contact_id;
$function$;
--> statement-breakpoint
-- Which of the claimed runs are test runs (waits are skipped in those).
CREATE FUNCTION app.test_enrollment_ids(p_ids uuid[]) RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO '' AS $$
  SELECT coalesce(array_agg(e.id), '{}') FROM public.workflow_enrollments e WHERE e.id = ANY (p_ids) AND e.context @> '{"test": true}'::jsonb;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.claim_test_enrollments(integer), app.test_enrollment_ids(uuid[]) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.claim_test_enrollments(integer), app.test_enrollment_ids(uuid[]) TO app_service;
