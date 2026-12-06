-- Automation step "Drip" (GHL's Drip mode): lets contacts through in batches, e.g. 50 every hour.
-- A run that reaches the step is given a release time (its batch); it waits until then. The time is kept on the
-- run (context dripStep / dripAt, in UTC text that sorts by time), so the current batch of a step is found from an
-- index on those keys, without a new table.
CREATE INDEX IF NOT EXISTS workflow_enrollments_drip_idx
  ON public.workflow_enrollments (workflow_id, (context ->> 'dripStep'), (context ->> 'dripAt'))
  WHERE context ? 'dripAt';
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.workflow_drip_slot(p_id uuid, p_step text, p_batch int, p_seconds int)
RETURNS timestamptz
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  e record;
  v_batch int := least(greatest(coalesce(p_batch, 1), 1), 100000);
  v_every interval := make_interval(secs => least(greatest(coalesce(p_seconds, 60), 60), 30 * 86400));
  v_last text;
  v_last_at timestamptz;
  v_n int;
  v_at timestamptz;
BEGIN
  SELECT x.id, x.workflow_id, x.context INTO e FROM public.workflow_enrollments x WHERE x.id = p_id AND x.status = 'active' FOR UPDATE;
  IF NOT FOUND OR coalesce(p_step, '') = '' THEN
    RETURN NULL;
  END IF;
  -- Already given a later time at this step (the step ran again before it was due): keep it.
  IF e.context ->> 'dripStep' = p_step AND (e.context ->> 'dripAt')::timestamptz > now() THEN
    RETURN (e.context ->> 'dripAt')::timestamptz;
  END IF;
  -- One run at a time per step, so a batch never takes more than its size.
  PERFORM pg_advisory_xact_lock(hashtextextended('drip:' || e.workflow_id::text || ':' || p_step, 0));

  SELECT x.context ->> 'dripAt' INTO v_last
    FROM public.workflow_enrollments x
   WHERE x.workflow_id = e.workflow_id AND x.context ? 'dripAt' AND x.context ->> 'dripStep' = p_step AND x.id <> e.id
   ORDER BY x.context ->> 'dripAt' DESC
   LIMIT 1;
  v_last_at := v_last::timestamptz;

  IF v_last IS NULL OR v_last_at + v_every <= now() THEN
    v_at := now(); -- no batch in this interval yet: this run starts one, let through now
  ELSE
    SELECT count(*) INTO v_n FROM (
      SELECT 1 FROM public.workflow_enrollments x
       WHERE x.workflow_id = e.workflow_id AND x.context ? 'dripAt' AND x.context ->> 'dripStep' = p_step
         AND x.context ->> 'dripAt' = v_last AND x.id <> e.id
       LIMIT v_batch) c;
    v_at := CASE WHEN v_n < v_batch THEN v_last_at ELSE v_last_at + v_every END;
  END IF;

  UPDATE public.workflow_enrollments
     SET context = coalesce(context, '{}'::jsonb) || jsonb_build_object(
           'dripStep', p_step,
           'dripAt', to_char(v_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
   WHERE id = e.id;
  RETURN v_at;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_drip_slot(uuid, text, int, int) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_drip_slot(uuid, text, int, int) TO app_service;
