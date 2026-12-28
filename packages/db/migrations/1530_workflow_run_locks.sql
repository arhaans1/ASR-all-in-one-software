-- A lock for automation runs in progress (docs/ARCHITECTURE.md "Runner"). The claim's 5-minute lease was next_run_at itself,
-- which app.advance_enrollment sets to now() after every step and a reached goal sets to now() at any moment: from a run's
-- second step on, an overlapping tick could claim the same run and send the same message again. locked_until belongs to the
-- runner alone, so what makes a run due no longer makes it free.
-- Additive: one nullable column and two new functions. app.claim_due_enrollments, app.claim_test_enrollments and
-- app.test_enrollment_ids stay as they are, so the app deployed before this keeps working; the new claim still moves
-- next_run_at too, which that older app respects.
ALTER TABLE "workflow_enrollments" ADD COLUMN "locked_until" timestamp with time zone;
--> statement-breakpoint

-- Claims due runs for one runner: up to p_limit runs of active automations, and up to 10 test runs of automations that
-- aren't on. `test`: a test run (its waits are skipped). One statement: rows another runner holds are skipped, and rows it
-- just claimed are checked again (next_run_at, locked_until) before they're taken.
CREATE FUNCTION app.claim_workflow_runs(p_limit integer)
RETURNS TABLE(id uuid, agency_id uuid, sub_account_id uuid, workflow_id uuid, contact_id uuid, current_step integer, steps jsonb, plan text, contact jsonb,
  location_name text, custom_values jsonb, test boolean)
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  WITH due AS (
    SELECT e.id FROM public.workflow_enrollments e
    JOIN public.workflows w ON w.id = e.workflow_id AND w.status = 'active'
    JOIN public.sub_accounts s0 ON s0.id = e.sub_account_id AND s0.deleted_at IS NULL
    JOIN public.agencies a0 ON a0.id = e.agency_id AND a0.deleted_at IS NULL
    WHERE e.status = 'active' AND e.next_run_at <= now() AND (e.locked_until IS NULL OR e.locked_until <= now())
      AND app.feature_state(e.sub_account_id, 'automations') = 'enabled'
    ORDER BY e.next_run_at
    LIMIT least(greatest(p_limit, 1), 200)
    FOR UPDATE OF e SKIP LOCKED
  ), due_tests AS (
    SELECT e.id FROM public.workflow_enrollments e
    JOIN public.workflows w ON w.id = e.workflow_id AND w.status <> 'active'
    JOIN public.sub_accounts s0 ON s0.id = e.sub_account_id AND s0.deleted_at IS NULL
    JOIN public.agencies a0 ON a0.id = e.agency_id AND a0.deleted_at IS NULL
    WHERE e.status = 'active' AND e.next_run_at <= now() AND (e.locked_until IS NULL OR e.locked_until <= now())
      AND e.context @> '{"test": true}'::jsonb
      AND app.feature_state(e.sub_account_id, 'automations') = 'enabled'
    ORDER BY e.next_run_at
    LIMIT 10
    FOR UPDATE OF e SKIP LOCKED
  ), leased AS (
    UPDATE public.workflow_enrollments e SET next_run_at = now() + interval '5 minutes', locked_until = now() + interval '5 minutes'
    FROM (SELECT due.id FROM due UNION ALL SELECT due_tests.id FROM due_tests) d WHERE e.id = d.id
    RETURNING e.*
  )
  SELECT l.id, l.agency_id, l.sub_account_id, l.workflow_id, l.contact_id, l.current_step, w.steps, a.plan,
    jsonb_build_object('first_name', c.first_name, 'last_name', c.last_name, 'email', c.email, 'phone', c.phone,
      'company_name', c.company_name, 'tags', to_jsonb(c.tags), 'custom_fields', c.custom_fields, 'unsubscribed', c.unsubscribed_at IS NOT NULL, 'dnd', to_jsonb(c.dnd_channels)),
    s.name,
    coalesce((SELECT jsonb_object_agg(v.key, v.value) FROM public.custom_values v WHERE v.sub_account_id = l.sub_account_id), '{}'::jsonb),
    l.context @> '{"test": true}'::jsonb
  FROM leased l
  JOIN public.sub_accounts s ON s.id = l.sub_account_id
  JOIN public.workflows w ON w.id = l.workflow_id
  JOIN public.agencies a ON a.id = l.agency_id
  JOIN public.contacts c ON c.id = l.contact_id;
$$;
--> statement-breakpoint

-- Gives claimed runs back once the runner is done with them. p_unstarted: claimed but never begun (no time left), so due
-- again at once. The others keep the next_run_at their last step (or a goal reached meanwhile) set. Finished runs too:
-- one that's started again must not find itself locked.
CREATE FUNCTION app.release_workflow_runs(p_ids uuid[], p_unstarted uuid[]) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.workflow_enrollments e
  SET locked_until = NULL, next_run_at = CASE WHEN e.id = ANY (p_unstarted) AND e.status = 'active' THEN now() ELSE e.next_run_at END
  WHERE e.id = ANY (p_ids || p_unstarted) AND e.locked_until IS NOT NULL;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.claim_workflow_runs(integer), app.release_workflow_runs(uuid[], uuid[]) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.claim_workflow_runs(integer), app.release_workflow_runs(uuid[], uuid[]) TO app_service;
