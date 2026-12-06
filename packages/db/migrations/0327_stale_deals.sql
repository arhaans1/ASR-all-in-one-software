-- "Deal stuck in a stage" (GHL's Stale Opportunities trigger): an open deal (in the chosen pipeline / stage, or any)
-- that nobody has changed for `days` days: not moved, renamed, re-valued, reassigned or its status changed
-- (opportunities.updated_at). Starts the automation for the deal's contact once per quiet spell: the enrollment keeps
-- the deal and its updated_at (context.staleDeal), so a deal that changes and goes quiet again starts it again.
-- A contact already in the automation is tried again on a later run. Run from the jobs tick; up to 200 contacts
-- per automation per run (the rest on the next runs).
CREATE FUNCTION app.run_stale_deal_triggers() RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE w record; v_n int := 0; v_added int; v_days int;
BEGIN
  FOR w IN
    SELECT wf.id, wf.agency_id, wf.sub_account_id, wf.trigger FROM public.workflows wf
    WHERE wf.status = 'active' AND wf.trigger ->> 'type' = 'opportunity_stale'
    FOR UPDATE OF wf SKIP LOCKED
  LOOP
    v_days := least(greatest(coalesce(nullif(w.trigger ->> 'days', '')::int, 7), 1), 365);
    WITH due AS (
      SELECT DISTINCT ON (o.contact_id) o.id, o.contact_id,
        o.id::text || '@' || to_char(o.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS stale_key
      FROM public.opportunities o
      WHERE o.sub_account_id = w.sub_account_id AND o.status = 'open'
        AND (coalesce(w.trigger ->> 'pipelineId', '') = '' OR o.pipeline_id::text = w.trigger ->> 'pipelineId')
        AND (coalesce(w.trigger ->> 'stageId', '') = '' OR o.stage_id::text = w.trigger ->> 'stageId')
        AND o.updated_at <= now() - make_interval(days => v_days)
        AND NOT EXISTS (
          SELECT 1 FROM public.workflow_enrollments e
          WHERE e.workflow_id = w.id AND e.contact_id = o.contact_id
            AND e.context ->> 'staleDeal' = o.id::text || '@' || to_char(o.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US'))
        AND NOT EXISTS (SELECT 1 FROM public.workflow_enrollments e WHERE e.workflow_id = w.id AND e.contact_id = o.contact_id AND e.status = 'active')
      ORDER BY o.contact_id, o.updated_at
      LIMIT 200
    ), ins AS (
      INSERT INTO public.workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id, context)
      SELECT w.agency_id, w.sub_account_id, w.id, d.contact_id, jsonb_build_object('staleDeal', d.stale_key, 'dealId', d.id)
      FROM due d
      ON CONFLICT (workflow_id, contact_id) WHERE status = 'active' DO NOTHING
      RETURNING id, contact_id
    ), ev AS (
      INSERT INTO public.workflow_events (agency_id, sub_account_id, workflow_id, enrollment_id, contact_id, kind, detail)
      SELECT w.agency_id, w.sub_account_id, w.id, ins.id, ins.contact_id, 'enrolled', 'opportunity_stale' FROM ins
      RETURNING 1
    )
    SELECT count(*) INTO v_added FROM ev;
    v_n := v_n + v_added;
  END LOOP;
  RETURN v_n;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.run_stale_deal_triggers() FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.run_stale_deal_triggers() TO app_service;
