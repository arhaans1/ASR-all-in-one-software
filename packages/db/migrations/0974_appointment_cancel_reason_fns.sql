-- Cancel reason (optional) on bookings: the visitor's manage link takes one, saved in the same update as the
-- cancellation so the "Appointment cancelled" automation already sees it.

-- The visitor cancels through their signed link, with an optional reason (up to 500 characters).
DROP FUNCTION app.cancel_appointment_public(uuid);
--> statement-breakpoint
CREATE FUNCTION app.cancel_appointment_public(p_appointment_id uuid, p_reason text DEFAULT NULL) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE a record; c record; v_reason text := nullif(left(btrim(coalesce(p_reason, '')), 500), '');
BEGIN
  SELECT * INTO a FROM public.appointments WHERE id = p_appointment_id FOR UPDATE;
  IF NOT FOUND OR a.status <> 'booked' OR a.starts_at <= now() THEN RETURN 'gone'; END IF;
  SELECT * INTO c FROM public.calendars WHERE id = a.calendar_id;
  IF c.notifications -> 'allowCancel' = 'false'::jsonb THEN RETURN 'off'; END IF;
  IF a.starts_at < now() + make_interval(hours => app.manage_cutoff_hours(c.notifications)) THEN RETURN 'late'; END IF;
  UPDATE public.appointments SET status = 'cancelled', cancel_reason = v_reason WHERE id = a.id;
  IF a.contact_id IS NOT NULL THEN
    INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
    VALUES (a.agency_id, a.sub_account_id, a.contact_id,
      'Cancelled "' || c.name || '" for ' || to_char(a.starts_at AT TIME ZONE c.timezone, 'Dy DD Mon YYYY, HH12:MI AM') || ' (' || c.timezone || ') using their booking link.'
      || CASE WHEN v_reason IS NOT NULL THEN E'\nReason: ' || v_reason ELSE '' END);
  END IF;
  RETURN 'ok';
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.cancel_appointment_public(uuid, text) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.cancel_appointment_public(uuid, text) TO app_service;
--> statement-breakpoint

-- {{appointment.*}} in automations: for "Appointment cancelled / no-show / completed" runs, the appointment that
-- fired it (the same match as app.workflow_notify_context), with its status and cancel reason; otherwise, as before,
-- the contact's next booked appointment.
CREATE OR REPLACE FUNCTION app.workflow_appointment(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record; t jsonb; v_type text; refs text[] := '{}'; r jsonb;
BEGIN
  SELECT en.contact_id, en.sub_account_id, en.enrolled_at, w.trigger INTO e
  FROM public.workflow_enrollments en JOIN public.workflows w ON w.id = en.workflow_id
  WHERE en.id = p_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  t := e.trigger;
  v_type := coalesce(t ->> 'type', '');
  IF v_type LIKE 'appointment\_%' THEN
    IF jsonb_typeof(t -> 'calendarIds') = 'array' THEN
      SELECT coalesce(array_agg(x), '{}') INTO refs FROM jsonb_array_elements_text(t -> 'calendarIds') x;
    END IF;
    IF cardinality(refs) = 0 AND coalesce(t ->> 'calendarId', '') <> '' THEN refs := ARRAY[t ->> 'calendarId']; END IF;
  END IF;
  IF v_type IN ('appointment_cancelled', 'appointment_no_show', 'appointment_completed') THEN
    SELECT jsonb_build_object(
        'starts_at', a.starts_at, 'timezone', c.timezone, 'calendar', c.name, 'location', c.location, 'meeting_url', a.meeting_url,
        'status', a.status, 'cancel_reason', a.cancel_reason,
        'host_name', (SELECT coalesce(nullif(p.full_name, ''), p.email) FROM public.profiles p
                      WHERE p.id = CASE WHEN c.kind = 'round_robin' THEN a.assigned_user_id ELSE c.owner_user_id END))
      INTO r
    FROM public.appointments a JOIN public.calendars c ON c.id = a.calendar_id
    WHERE a.contact_id = e.contact_id AND a.sub_account_id = e.sub_account_id
      AND a.status = CASE v_type WHEN 'appointment_cancelled' THEN 'cancelled' WHEN 'appointment_no_show' THEN 'no_show' ELSE 'completed' END
      AND (cardinality(refs) = 0 OR a.calendar_id::text = ANY (refs))
      AND a.updated_at BETWEEN e.enrolled_at - interval '1 day' AND e.enrolled_at + interval '1 minute'
    ORDER BY abs(extract(epoch FROM e.enrolled_at - a.updated_at)) ASC
    LIMIT 1;
    IF r IS NOT NULL THEN RETURN r; END IF;
  END IF;
  SELECT jsonb_build_object(
      'starts_at', a.starts_at, 'timezone', c.timezone, 'calendar', c.name, 'location', c.location, 'meeting_url', a.meeting_url,
      'status', a.status, 'cancel_reason', a.cancel_reason,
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
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_appointment(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_appointment(uuid) TO app_service;
--> statement-breakpoint

-- "Notify team": the same appointment context, now with the cancel reason ({{appointment.cancel_reason}}).
CREATE OR REPLACE FUNCTION app.workflow_notify_context(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  e record;
  v_type text;
  v_appt jsonb;
  v_form jsonb;
BEGIN
  SELECT en.contact_id, en.sub_account_id, en.enrolled_at, w.trigger INTO e
  FROM public.workflow_enrollments en JOIN public.workflows w ON w.id = en.workflow_id
  WHERE en.id = p_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  v_type := coalesce(e.trigger ->> 'type', '');

  IF v_type IN ('appointment_booked', 'appointment_rescheduled', 'appointment_cancelled', 'appointment_no_show', 'appointment_completed') THEN
    SELECT jsonb_build_object('starts_at', a.starts_at, 'timezone', c.timezone, 'calendar', c.name, 'location', c.location,
        'meeting_url', a.meeting_url, 'status', a.status, 'cancel_reason', a.cancel_reason, 'answers', a.answers,
        'host_name', (SELECT coalesce(nullif(p.full_name, ''), p.email) FROM public.profiles p WHERE p.id = coalesce(a.assigned_user_id, c.owner_user_id)),
        'host_time_zone', (SELECT nullif(btrim(up.prefs ->> 'timeZone'), '') FROM public.user_preferences up WHERE up.user_id = coalesce(a.assigned_user_id, c.owner_user_id)))
      INTO v_appt
    FROM public.appointments a
    JOIN public.calendars c ON c.id = a.calendar_id AND c.sub_account_id = a.sub_account_id
    CROSS JOIN LATERAL (SELECT CASE v_type
        WHEN 'appointment_booked' THEN a.created_at
        WHEN 'appointment_rescheduled' THEN coalesce(a.rescheduled_at, a.updated_at)
        ELSE a.updated_at END AS at) t
    WHERE a.sub_account_id = e.sub_account_id AND a.contact_id = e.contact_id
      AND app.trigger_ref_ok(e.trigger, 'calendarId', a.calendar_id::text)
      AND a.status = CASE v_type
        WHEN 'appointment_cancelled' THEN 'cancelled'
        WHEN 'appointment_no_show' THEN 'no_show'
        WHEN 'appointment_completed' THEN 'completed'
        ELSE a.status END
      AND t.at BETWEEN e.enrolled_at - interval '1 day' AND e.enrolled_at + interval '1 minute'
    ORDER BY abs(extract(epoch FROM e.enrolled_at - t.at)) ASC
    LIMIT 1;
  END IF;
  IF v_appt IS NULL THEN
    SELECT jsonb_build_object('starts_at', a.starts_at, 'timezone', c.timezone, 'calendar', c.name, 'location', c.location,
        'meeting_url', a.meeting_url, 'status', a.status, 'cancel_reason', a.cancel_reason, 'answers', a.answers,
        'host_name', (SELECT coalesce(nullif(p.full_name, ''), p.email) FROM public.profiles p WHERE p.id = coalesce(a.assigned_user_id, c.owner_user_id)),
        'host_time_zone', (SELECT nullif(btrim(up.prefs ->> 'timeZone'), '') FROM public.user_preferences up WHERE up.user_id = coalesce(a.assigned_user_id, c.owner_user_id)))
      INTO v_appt
    FROM public.appointments a
    JOIN public.calendars c ON c.id = a.calendar_id AND c.sub_account_id = a.sub_account_id
    WHERE a.sub_account_id = e.sub_account_id AND a.contact_id = e.contact_id AND a.status IN ('booked', 'pending_payment')
      AND a.ends_at > now()
    ORDER BY a.starts_at ASC
    LIMIT 1;
  END IF;

  SELECT jsonb_build_object('form', f.name, 'answers', s.answers) INTO v_form
  FROM public.form_submissions s JOIN public.forms f ON f.id = s.form_id
  WHERE s.sub_account_id = e.sub_account_id AND s.contact_id = e.contact_id
    AND (v_type <> 'form_submitted' OR app.trigger_ref_ok(e.trigger, 'formId', s.form_id::text))
    AND s.created_at BETWEEN e.enrolled_at - interval '1 day' AND e.enrolled_at + interval '1 minute'
  ORDER BY s.created_at DESC
  LIMIT 1;

  RETURN jsonb_build_object('appointment', v_appt, 'form', v_form);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_notify_context(uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_notify_context(uuid) TO app_service;
