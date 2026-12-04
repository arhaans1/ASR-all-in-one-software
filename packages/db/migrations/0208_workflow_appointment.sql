-- {{appointment.*}} merge fields in automations: the contact's next booked appointment (the same one
-- "Wait until event time" uses), preferring the calendars an appointment trigger is narrowed to.
CREATE OR REPLACE FUNCTION app.workflow_appointment(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record; t jsonb; refs text[] := '{}'; r jsonb;
BEGIN
  SELECT en.contact_id, en.sub_account_id, w.trigger INTO e
  FROM public.workflow_enrollments en JOIN public.workflows w ON w.id = en.workflow_id
  WHERE en.id = p_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  t := e.trigger;
  IF coalesce(t ->> 'type', '') LIKE 'appointment\_%' THEN
    IF jsonb_typeof(t -> 'calendarIds') = 'array' THEN
      SELECT coalesce(array_agg(x), '{}') INTO refs FROM jsonb_array_elements_text(t -> 'calendarIds') x;
    END IF;
    IF cardinality(refs) = 0 AND coalesce(t ->> 'calendarId', '') <> '' THEN refs := ARRAY[t ->> 'calendarId']; END IF;
  END IF;
  SELECT jsonb_build_object(
      'starts_at', a.starts_at, 'timezone', c.timezone, 'calendar', c.name, 'location', c.location, 'meeting_url', a.meeting_url,
      'host_name', (SELECT coalesce(nullif(p.full_name, ''), p.email) FROM public.profiles p
                    WHERE p.id = CASE WHEN c.kind = 'round_robin' THEN a.assigned_user_id ELSE c.owner_user_id END))
    INTO r
  FROM public.appointments a JOIN public.calendars c ON c.id = a.calendar_id
  WHERE a.contact_id = e.contact_id AND a.sub_account_id = e.sub_account_id AND a.status = 'booked'
    AND a.starts_at > now() - interval '1 day'
    AND (cardinality(refs) = 0 OR a.calendar_id::text = ANY (refs))
  ORDER BY a.starts_at ASC LIMIT 1;
  RETURN r;
END; $$;

REVOKE ALL ON FUNCTION app.workflow_appointment(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.workflow_appointment(uuid) TO app_service;
