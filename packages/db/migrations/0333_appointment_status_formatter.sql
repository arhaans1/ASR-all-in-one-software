-- Automation steps (GHL parity):
--  * "Update appointment status": marks the contact's appointment showed (completed), no-show or cancelled. A booked
--    one only: for completed / no-show the latest that has started (in the last 30 days), for cancelled the next one
--    coming up. Narrowed to the step's calendars, else to the calendars an appointment trigger is narrowed to (the
--    way {{appointment.*}} picks one). The status change starts "Appointment marked no-show / completed / cancelled"
--    automations like a change by the team does; the runner then updates the connected calendar.
--  * "Formatter": the result is {{formatter.result}} in later steps of the run (kept on the enrollment, so it
--    survives waits).
CREATE FUNCTION app.workflow_set_appointment_status(p_id uuid, p_calendars text[], p_status text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record; t jsonb; refs text[] := coalesce(p_calendars, '{}'); v_id uuid;
BEGIN
  IF p_status IS NULL OR p_status NOT IN ('completed', 'no_show', 'cancelled') THEN RETURN NULL; END IF;
  SELECT en.contact_id, en.sub_account_id, w.trigger INTO e
  FROM public.workflow_enrollments en JOIN public.workflows w ON w.id = en.workflow_id
  WHERE en.id = p_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF cardinality(refs) = 0 THEN
    t := e.trigger;
    IF coalesce(t ->> 'type', '') LIKE 'appointment\_%' THEN
      IF jsonb_typeof(t -> 'calendarIds') = 'array' THEN
        SELECT coalesce(array_agg(x), '{}') INTO refs FROM jsonb_array_elements_text(t -> 'calendarIds') x;
      END IF;
      IF cardinality(refs) = 0 AND coalesce(t ->> 'calendarId', '') <> '' THEN refs := ARRAY[t ->> 'calendarId']; END IF;
    END IF;
  END IF;
  IF p_status = 'cancelled' THEN
    SELECT a.id INTO v_id FROM public.appointments a
    WHERE a.contact_id = e.contact_id AND a.sub_account_id = e.sub_account_id AND a.status = 'booked'
      AND a.starts_at > now() AND (cardinality(refs) = 0 OR a.calendar_id::text = ANY (refs))
    ORDER BY a.starts_at ASC LIMIT 1 FOR UPDATE;
  ELSE
    SELECT a.id INTO v_id FROM public.appointments a
    WHERE a.contact_id = e.contact_id AND a.sub_account_id = e.sub_account_id AND a.status = 'booked'
      AND a.starts_at <= now() AND a.starts_at > now() - interval '30 days'
      AND (cardinality(refs) = 0 OR a.calendar_id::text = ANY (refs))
    ORDER BY a.starts_at DESC LIMIT 1 FOR UPDATE;
  END IF;
  IF v_id IS NULL THEN RETURN NULL; END IF;
  UPDATE public.appointments SET status = p_status WHERE id = v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_set_appointment_status(uuid, text[], text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_set_appointment_status(uuid, text[], text) TO app_service;
--> statement-breakpoint
-- Keeps a Formatter result on the run (p_value) or reads it back (NULL).
CREATE FUNCTION app.workflow_formatter(p_id uuid, p_value text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v text;
BEGIN
  IF p_value IS NULL THEN
    SELECT coalesce(context ->> 'formatterResult', '') INTO v FROM public.workflow_enrollments WHERE id = p_id;
    RETURN coalesce(v, '');
  END IF;
  UPDATE public.workflow_enrollments SET context = coalesce(context, '{}'::jsonb) || jsonb_build_object('formatterResult', left(p_value, 4000))
  WHERE id = p_id;
  RETURN left(p_value, 4000);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_formatter(uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_formatter(uuid, text) TO app_service;
