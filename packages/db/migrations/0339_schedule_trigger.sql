-- "Scheduler" automation trigger (GHL parity): starts the automation on a schedule in the client account's time zone,
-- every day, on chosen weekdays or on a day of the month (31 = the month's last day when it's shorter), at a time,
-- for every contact or those with any of the trigger's tags. Run from the jobs tick, once per contact per scheduled
-- time (enrollment context scheduleSlot), up to 1,000 contacts per automation per run; the rest follow on the next
-- runs. A scheduled time is acted on for 6 hours (so a contact still in an earlier run is tried again when it ends,
-- and turning the automation on shortly after a time still counts it); after that it's skipped.

-- The latest scheduled time at or before now, or null (bad settings or none in the last 32 days).
CREATE FUNCTION app.schedule_slot(p_trigger jsonb, p_tz text) RETURNS timestamptz
LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE v_tz text := coalesce(nullif(p_tz, ''), 'Asia/Kolkata'); v_time time; v_dom int; v_days int[]; v_freq text;
  v_today date; v_slot timestamptz;
BEGIN
  IF coalesce(p_trigger ->> 'time', '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' THEN RETURN NULL; END IF;
  v_time := (p_trigger ->> 'time')::time;
  v_freq := coalesce(p_trigger ->> 'frequency', 'weekly');
  v_dom := least(greatest(coalesce(nullif(p_trigger ->> 'dayOfMonth', '')::int, 1), 1), 31);
  SELECT coalesce(array_agg(array_position(ARRAY['mon','tue','wed','thu','fri','sat','sun'], d)), '{}') INTO v_days
  FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(p_trigger -> 'weekdays') = 'array' THEN p_trigger -> 'weekdays' ELSE '[]'::jsonb END) d;
  BEGIN
    v_today := (now() AT TIME ZONE v_tz)::date;
  EXCEPTION WHEN invalid_parameter_value THEN
    v_tz := 'Asia/Kolkata';
    v_today := (now() AT TIME ZONE v_tz)::date;
  END;
  SELECT max((d::date + v_time) AT TIME ZONE v_tz) INTO v_slot
  FROM generate_series(v_today - 32, v_today, interval '1 day') d
  WHERE (d::date + v_time) AT TIME ZONE v_tz <= now()
    AND CASE v_freq
      WHEN 'daily' THEN true
      WHEN 'weekly' THEN extract(isodow FROM d)::int = ANY (v_days)
      WHEN 'monthly' THEN extract(day FROM d)::int = least(v_dom, extract(day FROM (date_trunc('month', d) + interval '1 month - 1 day'))::int)
      ELSE false END;
  RETURN v_slot;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.schedule_slot(jsonb, text) FROM public;
--> statement-breakpoint
CREATE FUNCTION app.run_schedule_triggers() RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE w record; v_n int := 0; v_added int; v_slot timestamptz; v_key text; v_tags text[];
BEGIN
  FOR w IN
    SELECT wf.id, wf.agency_id, wf.sub_account_id, wf.trigger, s.timezone FROM public.workflows wf
    JOIN public.sub_accounts s ON s.id = wf.sub_account_id
    WHERE wf.status = 'active' AND wf.trigger ->> 'type' = 'schedule'
    FOR UPDATE OF wf SKIP LOCKED
  LOOP
    v_slot := app.schedule_slot(w.trigger, w.timezone);
    CONTINUE WHEN v_slot IS NULL OR v_slot <= now() - interval '6 hours';
    v_key := to_char(v_slot AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI"Z"');
    SELECT coalesce(array_agg(lower(btrim(t))), '{}') INTO v_tags
    FROM jsonb_array_elements_text(CASE WHEN jsonb_typeof(w.trigger -> 'tags') = 'array' THEN w.trigger -> 'tags' ELSE '[]'::jsonb END) t
    WHERE length(btrim(t)) > 0;
    WITH due AS (
      SELECT c.id FROM public.contacts c
      WHERE c.sub_account_id = w.sub_account_id
        AND (cardinality(v_tags) = 0 OR EXISTS (SELECT 1 FROM unnest(c.tags) ct WHERE lower(ct) = ANY (v_tags)))
        AND NOT EXISTS (SELECT 1 FROM public.workflow_enrollments e WHERE e.workflow_id = w.id AND e.contact_id = c.id
          AND (e.status = 'active' OR e.context ->> 'scheduleSlot' = v_key))
      ORDER BY c.created_at, c.id
      LIMIT 1000
    ), ins AS (
      INSERT INTO public.workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id, context)
      SELECT w.agency_id, w.sub_account_id, w.id, d.id, jsonb_build_object('scheduleSlot', v_key) FROM due d
      ON CONFLICT (workflow_id, contact_id) WHERE status = 'active' DO NOTHING
      RETURNING id, contact_id
    ), ev AS (
      INSERT INTO public.workflow_events (agency_id, sub_account_id, workflow_id, enrollment_id, contact_id, kind, detail)
      SELECT w.agency_id, w.sub_account_id, w.id, ins.id, ins.contact_id, 'enrolled', 'schedule' FROM ins
      RETURNING 1
    )
    SELECT count(*) INTO v_added FROM ev;
    v_n := v_n + v_added;
  END LOOP;
  RETURN v_n;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.run_schedule_triggers() FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.run_schedule_triggers() TO app_service;
