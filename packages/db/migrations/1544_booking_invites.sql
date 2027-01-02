DROP INDEX "workflow_enrollments_live_key";--> statement-breakpoint
ALTER TABLE "appointments" ADD COLUMN "copy_event_id" text;--> statement-breakpoint
ALTER TABLE "appointments" ADD COLUMN "booker_email" text;--> statement-breakpoint
ALTER TABLE "appointments" ADD COLUMN "booker_name" text;--> statement-breakpoint
ALTER TABLE "calendars" ADD COLUMN "invite_booker" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "calendars" ADD COLUMN "extra_invitees" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "workflow_enrollments" ADD COLUMN "appointment_id" uuid;--> statement-breakpoint
CREATE UNIQUE INDEX "workflow_enrollments_live_key" ON "workflow_enrollments" USING btree ("workflow_id","contact_id",coalesce("appointment_id", '00000000-0000-0000-0000-000000000000'::uuid)) WHERE "workflow_enrollments"."status" = 'active';--> statement-breakpoint
ALTER TABLE "calendars" ADD CONSTRAINT "calendars_extra_invitees_check" CHECK (cardinality("calendars"."extra_invitees") <= 20);--> statement-breakpoint
-- Functions. One automation run per booking: the index above now tells a contact's bookings apart, so every function that
-- starts runs must stop naming the old pair of columns in ON CONFLICT. They are changed in place (only that clause), so
-- whatever version is live keeps the rest of its body, its owner and its rights.
DO $patch$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT pg_get_functiondef(p.oid) AS def FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname IN ('app', 'public') AND p.prokind = 'f' AND p.prosrc LIKE '%ON CONFLICT (workflow_id, contact_id) WHERE status = ''active'' DO NOTHING%'
  LOOP
    EXECUTE replace(r.def, 'ON CONFLICT (workflow_id, contact_id) WHERE status = ''active'' DO NOTHING', 'ON CONFLICT DO NOTHING');
  END LOOP;
  -- Merging contacts: runs about different bookings both go on.
  SELECT pg_get_functiondef('app.merge_contacts(uuid,uuid)'::regprocedure) AS def INTO r;
  IF strpos(r.def, 'x.contact_id = k.id AND x.status = ''active''') = 0 THEN RAISE EXCEPTION 'merge_contacts has changed'; END IF;
  EXECUTE replace(r.def, 'x.contact_id = k.id AND x.status = ''active''', 'x.contact_id = k.id AND x.status = ''active'' AND x.appointment_id IS NOT DISTINCT FROM e.appointment_id');
END; $patch$;
--> statement-breakpoint
-- The booking a run is about travels from the appointment's trigger to the new run in a transaction setting, so
-- app.enroll_contact keeps its signature.
CREATE FUNCTION app.bind_enrollment_appointment() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v text := current_setting('app.enroll_appointment', true);
BEGIN
  IF NEW.appointment_id IS NULL AND coalesce(v, '') <> '' THEN NEW.appointment_id := v::uuid; END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.bind_enrollment_appointment() FROM public;
--> statement-breakpoint
CREATE TRIGGER bind_enrollment_appointment BEFORE INSERT ON public.workflow_enrollments FOR EACH ROW EXECUTE FUNCTION app.bind_enrollment_appointment();
--> statement-breakpoint
CREATE FUNCTION app.enroll_appointment(p_appointment_id uuid, p_sub_account_id uuid, p_contact_id uuid, p_type text, p_calendar_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM set_config('app.enroll_appointment', p_appointment_id::text, true);
  PERFORM app.enroll_contact(p_sub_account_id, p_contact_id, p_type, p_calendar_id::text, NULL);
  PERFORM set_config('app.enroll_appointment', '', true);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.enroll_appointment(uuid, uuid, uuid, text, uuid) FROM public;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.on_appointment_booked() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  -- A repeat booking (docs/CALENDARS.md) starts one run, for its first time: they're all made in one transaction.
  IF NEW.source = 'team' AND EXISTS (SELECT 1 FROM public.appointments x WHERE x.contact_id = NEW.contact_id AND x.calendar_id = NEW.calendar_id
    AND x.id <> NEW.id AND x.source = 'team' AND x.created_at = NEW.created_at) THEN RETURN NULL; END IF;
  IF NEW.contact_id IS NOT NULL AND NEW.status = 'booked' THEN PERFORM app.enroll_appointment(NEW.id, NEW.sub_account_id, NEW.contact_id, 'appointment_booked', NEW.calendar_id); END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.on_appointment_status() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.contact_id IS NOT NULL AND NEW.status IS DISTINCT FROM OLD.status THEN
    IF NEW.status = 'no_show' THEN
      PERFORM app.enroll_appointment(NEW.id, NEW.sub_account_id, NEW.contact_id, 'appointment_no_show', NEW.calendar_id);
    ELSIF NEW.status = 'completed' THEN
      PERFORM app.enroll_appointment(NEW.id, NEW.sub_account_id, NEW.contact_id, 'appointment_completed', NEW.calendar_id);
    ELSIF NEW.status = 'cancelled' AND OLD.status = 'booked' THEN
      PERFORM app.enroll_appointment(NEW.id, NEW.sub_account_id, NEW.contact_id, 'appointment_cancelled', NEW.calendar_id);
      -- Runs waiting for this appointment's time look at it again (the runner then waits for the new time, or ends the run).
      UPDATE public.workflow_enrollments e SET next_run_at = now()
      WHERE e.sub_account_id = NEW.sub_account_id AND e.contact_id = NEW.contact_id AND e.status = 'active' AND e.context -> 'apptWait' ->> 'id' = NEW.id::text;
    END IF;
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.on_appointment_moved() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.contact_id IS NOT NULL AND NEW.status = 'booked' AND OLD.status = 'booked' AND NEW.starts_at IS DISTINCT FROM OLD.starts_at THEN
    PERFORM app.enroll_appointment(NEW.id, NEW.sub_account_id, NEW.contact_id, 'appointment_rescheduled', NEW.calendar_id);
    -- Runs waiting for this appointment's time look at it again (the runner then waits for the new time, or ends the run).
    UPDATE public.workflow_enrollments e SET next_run_at = now()
    WHERE e.sub_account_id = NEW.sub_account_id AND e.contact_id = NEW.contact_id AND e.status = 'active' AND e.context -> 'apptWait' ->> 'id' = NEW.id::text;
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.on_order_paid_booking() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE a record; c record;
BEGIN
  SELECT * INTO a FROM public.appointments WHERE order_id = NEW.id AND status IN ('pending_payment', 'cancelled') FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO c FROM public.calendars WHERE id = a.calendar_id;
  BEGIN
    UPDATE public.appointments SET status = 'booked' WHERE id = a.id;
    IF a.contact_id IS NOT NULL THEN
      INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
      VALUES (a.agency_id, a.sub_account_id, a.contact_id,
        'Paid for "' || c.name || '" on ' || to_char(a.starts_at AT TIME ZONE c.timezone, 'Dy DD Mon YYYY, HH12:MI AM') || ': booking confirmed');
      PERFORM app.enroll_appointment(a.id, a.sub_account_id, a.contact_id, 'appointment_booked', a.calendar_id);
    END IF;
  EXCEPTION WHEN exclusion_violation THEN
    IF a.contact_id IS NOT NULL THEN
      INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
      VALUES (a.agency_id, a.sub_account_id, a.contact_id,
        'Paid for "' || c.name || '" on ' || to_char(a.starts_at AT TIME ZONE c.timezone, 'Dy DD Mon YYYY, HH12:MI AM')
          || ' after the 30-minute hold ran out, and the time has been taken since. Refund the order or book another time with them.');
    END IF;
  END;
  RETURN NULL;
END; $$;
--> statement-breakpoint
-- An automation started by another one is about the same booking.
CREATE OR REPLACE FUNCTION app.workflow_start_other(p_id uuid, p_workflow_id uuid) RETURNS text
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

  INSERT INTO public.workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id, appointment_id, context)
  VALUES (e.agency_id, e.sub_account_id, w.id, e.contact_id, e.appointment_id,
    coalesce(e.context, '{}'::jsonb) || jsonb_build_object('startDepth', v_depth + 1, 'startedBy', e.workflow_id))
  ON CONFLICT DO NOTHING
  RETURNING id INTO v_new;

  IF v_new IS NULL THEN
    -- No row: a run is already live, or automations are locked for the account (skip_locked_enrollment).
    RETURN CASE WHEN EXISTS (SELECT 1 FROM public.workflow_enrollments x
                             WHERE x.workflow_id = w.id AND x.contact_id = e.contact_id AND x.status = 'active' AND x.appointment_id IS NOT DISTINCT FROM e.appointment_id)
      THEN 'already' ELSE 'not_started' END;
  END IF;
  INSERT INTO public.workflow_events (agency_id, sub_account_id, workflow_id, enrollment_id, contact_id, kind, detail)
  SELECT e.agency_id, e.sub_account_id, w.id, v_new, e.contact_id, 'enrolled',
    left('Started by the automation “' || coalesce((SELECT name FROM public.workflows WHERE id = e.workflow_id), '') || '”', 300);
  RETURN 'started';
END; $$;
--> statement-breakpoint
-- The appointment a run is about, in this order:
-- 1. the one whose trigger started it (kept even if it was deleted since: the run never turns to another booking);
-- 2. for runs of appointment triggers without one (started before this change, by hand, or as a test): the contact's
--    appointment that was booked, moved, cancelled… closest to when the run started;
-- 3. for other runs: the one a "Wait until event time" step waited for, unless that was cancelled.
-- Null: the run isn't about one, and the caller uses the contact's next booked appointment.
CREATE FUNCTION app.workflow_run_appointment(p_id uuid) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record; v_type text; v_id uuid;
BEGIN
  SELECT en.contact_id, en.sub_account_id, en.enrolled_at, en.appointment_id, en.context, w.trigger INTO e
  FROM public.workflow_enrollments en JOIN public.workflows w ON w.id = en.workflow_id
  WHERE en.id = p_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF e.appointment_id IS NOT NULL THEN RETURN e.appointment_id; END IF;
  v_type := coalesce(e.trigger ->> 'type', '');
  IF v_type IN ('appointment_booked', 'appointment_rescheduled', 'appointment_cancelled', 'appointment_no_show', 'appointment_completed') THEN
    SELECT a.id INTO v_id
    FROM public.appointments a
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
    ORDER BY abs(extract(epoch FROM e.enrolled_at - t.at)) ASC, a.id
    LIMIT 1;
    IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  END IF;
  SELECT a.id INTO v_id FROM public.appointments a
  WHERE a.id::text = e.context ->> 'apptId' AND a.sub_account_id = e.sub_account_id AND a.contact_id = e.contact_id
    AND a.status IN ('booked', 'completed', 'no_show');
  RETURN v_id;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_run_appointment(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_run_appointment(uuid) TO app_service;
--> statement-breakpoint
-- {{appointment.*}}: the booking the run is about.
CREATE OR REPLACE FUNCTION app.workflow_appointment(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record; t jsonb; v_type text; refs text[] := '{}'; r jsonb; v_appt uuid;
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
  v_appt := app.workflow_run_appointment(p_id);
  IF v_appt IS NOT NULL THEN
    SELECT jsonb_build_object(
        'starts_at', a.starts_at, 'timezone', c.timezone, 'calendar', c.name, 'location', c.location, 'meeting_url', a.meeting_url,
        'status', a.status, 'cancel_reason', a.cancel_reason,
        'host_name', (SELECT coalesce(nullif(p.full_name, ''), p.email) FROM public.profiles p
                      WHERE p.id = CASE WHEN c.kind = 'round_robin' THEN a.assigned_user_id ELSE c.owner_user_id END))
      INTO r
    FROM public.appointments a JOIN public.calendars c ON c.id = a.calendar_id
    WHERE a.id = v_appt AND a.sub_account_id = e.sub_account_id AND a.contact_id = e.contact_id;
    RETURN r;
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
CREATE OR REPLACE FUNCTION app.workflow_event_time(p_id uuid, p_source text, p_ref text) RETURNS timestamptz
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record; v text; v_appt record;
BEGIN
  SELECT * INTO e FROM public.workflow_enrollments WHERE id = p_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF p_source = 'webinar' THEN
    RETURN (SELECT r.session_at FROM public.webinar_registrations r
            WHERE r.contact_id = e.contact_id AND r.sub_account_id = e.sub_account_id
              AND (coalesce(p_ref, '') = '' OR r.webinar_id::text = p_ref)
            ORDER BY r.registered_at DESC LIMIT 1);
  ELSIF p_source = 'appointment' THEN
    SELECT x.id, a.calendar_id, a.starts_at, a.status INTO v_appt
    FROM (SELECT app.workflow_run_appointment(p_id) AS id) x LEFT JOIN public.appointments a ON a.id = x.id;
    IF v_appt.id IS NOT NULL AND (coalesce(p_ref, '') = '' OR v_appt.calendar_id::text = p_ref) THEN
      RETURN CASE WHEN v_appt.status IN ('booked', 'completed', 'no_show') THEN v_appt.starts_at END;
    END IF;
    RETURN (SELECT a.starts_at FROM public.appointments a
            WHERE a.contact_id = e.contact_id AND a.sub_account_id = e.sub_account_id AND a.status = 'booked'
              AND (coalesce(p_ref, '') = '' OR a.calendar_id::text = p_ref)
              AND a.starts_at > now() - interval '1 day'
            ORDER BY a.starts_at ASC LIMIT 1);
  ELSIF p_source = 'custom_value' THEN
    SELECT cv.value INTO v FROM public.custom_values cv WHERE cv.sub_account_id = e.sub_account_id AND cv.key = p_ref;
  ELSIF p_source = 'date' THEN
    v := p_ref;
  ELSIF p_source = 'funnel' THEN
    SELECT f.settings ->> 'eventStart' INTO v FROM public.funnels f
    WHERE f.sub_account_id = e.sub_account_id AND (f.assets -> 'workflowIds') ? e.workflow_id::text LIMIT 1;
  ELSE
    RETURN NULL;
  END IF;
  IF v IS NULL OR v !~ '^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}' THEN RETURN NULL; END IF;
  BEGIN
    RETURN v::timestamptz;
  EXCEPTION WHEN others THEN
    RETURN NULL;
  END;
END; $$;
--> statement-breakpoint
-- "Wait until event time" on an appointment: which one and when. A run that isn't about a booking settles on the contact's
-- next one here, and its messages are about that one from then on. "cancelled": the run's own booking is off.
CREATE FUNCTION app.workflow_appointment_wait(p_id uuid, p_ref text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record; v_run uuid; a record; v_type text;
BEGIN
  SELECT en.contact_id, en.sub_account_id, en.appointment_id, w.trigger INTO e
  FROM public.workflow_enrollments en JOIN public.workflows w ON w.id = en.workflow_id
  WHERE en.id = p_id FOR UPDATE OF en;
  IF NOT FOUND THEN RETURN NULL; END IF;
  v_type := coalesce(e.trigger ->> 'type', '');
  v_run := app.workflow_run_appointment(p_id);
  IF v_run IS NOT NULL THEN
    SELECT x.id, x.calendar_id, x.starts_at, x.status INTO a FROM public.appointments x WHERE x.id = v_run;
    IF a.id IS NULL OR coalesce(p_ref, '') = '' OR a.calendar_id::text = p_ref THEN
      -- A run about no booking in particular that has outlived the one it waited for moves on to the next, if there is one.
      IF e.appointment_id IS NOT NULL OR v_type LIKE 'appointment\_%' OR a.starts_at > now() - interval '1 day' THEN
        RETURN jsonb_build_object('id', v_run,
          'at', CASE WHEN a.status IN ('booked', 'completed', 'no_show') THEN a.starts_at END,
          'cancelled', (a.id IS NULL OR a.status = 'cancelled') AND v_type <> 'appointment_cancelled');
      END IF;
    END IF;
  END IF;
  SELECT x.id, x.starts_at INTO a FROM public.appointments x
  WHERE x.contact_id = e.contact_id AND x.sub_account_id = e.sub_account_id AND x.status = 'booked'
    AND (coalesce(p_ref, '') = '' OR x.calendar_id::text = p_ref)
    AND x.starts_at > now() - interval '1 day'
  ORDER BY x.starts_at ASC, x.id LIMIT 1;
  IF a.id IS NULL THEN RETURN jsonb_build_object('id', NULL, 'at', NULL, 'cancelled', false); END IF;
  IF e.appointment_id IS NULL THEN
    UPDATE public.workflow_enrollments SET context = coalesce(context, '{}'::jsonb) || jsonb_build_object('apptId', a.id) WHERE id = p_id;
  END IF;
  RETURN jsonb_build_object('id', a.id, 'at', a.starts_at, 'cancelled', false);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_appointment_wait(uuid, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_appointment_wait(uuid, text) TO app_service;
--> statement-breakpoint
-- What a run is waiting for: kept while it waits, so a move or cancellation wakes it (on_appointment_moved / _status) and
-- the runner can tell whether the time still holds. p_wait null: read it and clear it.
CREATE FUNCTION app.workflow_appointment_mark(p_id uuid, p_wait jsonb) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v jsonb;
BEGIN
  SELECT context -> 'apptWait' INTO v FROM public.workflow_enrollments WHERE id = p_id FOR UPDATE;
  IF p_wait IS NOT NULL THEN
    UPDATE public.workflow_enrollments SET context = coalesce(context, '{}'::jsonb) || jsonb_build_object('apptWait', p_wait) WHERE id = p_id;
  ELSIF v IS NOT NULL THEN
    UPDATE public.workflow_enrollments SET context = context - 'apptWait' WHERE id = p_id;
  END IF;
  RETURN v;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.workflow_appointment_mark(uuid, jsonb) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.workflow_appointment_mark(uuid, jsonb) TO app_service;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.workflow_notify_context(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  e record;
  v_type text;
  v_appt jsonb;
  v_form jsonb;
  v_run uuid;
BEGIN
  SELECT en.contact_id, en.sub_account_id, en.enrolled_at, w.trigger INTO e
  FROM public.workflow_enrollments en JOIN public.workflows w ON w.id = en.workflow_id
  WHERE en.id = p_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  v_type := coalesce(e.trigger ->> 'type', '');

  v_run := app.workflow_run_appointment(p_id);
  IF v_run IS NOT NULL THEN
    SELECT jsonb_build_object('starts_at', a.starts_at, 'timezone', c.timezone, 'calendar', c.name, 'location', c.location,
        'meeting_url', a.meeting_url, 'status', a.status, 'cancel_reason', a.cancel_reason, 'answers', a.answers,
        'host_name', (SELECT coalesce(nullif(p.full_name, ''), p.email) FROM public.profiles p WHERE p.id = coalesce(a.assigned_user_id, c.owner_user_id)),
        'host_time_zone', (SELECT nullif(btrim(up.prefs ->> 'timeZone'), '') FROM public.user_preferences up WHERE up.user_id = coalesce(a.assigned_user_id, c.owner_user_id)))
      INTO v_appt
    FROM public.appointments a
    JOIN public.calendars c ON c.id = a.calendar_id AND c.sub_account_id = a.sub_account_id
    WHERE a.id = v_run AND a.sub_account_id = e.sub_account_id AND a.contact_id = e.contact_id;
  ELSE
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

  SELECT jsonb_build_object('form', f.name, 'answers', s.answers, 'ai_check', s.ai_check, 'ai_reasons', s.ai_reasons) INTO v_form
  FROM public.form_submissions s JOIN public.forms f ON f.id = s.form_id
  WHERE s.sub_account_id = e.sub_account_id AND s.contact_id = e.contact_id
    AND (v_type NOT IN ('form_submitted', 'form_ai_approved', 'form_ai_rejected') OR app.trigger_ref_ok(e.trigger, 'formId', s.form_id::text))
    AND s.created_at BETWEEN e.enrolled_at - CASE WHEN v_type LIKE 'form_ai_%' THEN interval '1 year' ELSE interval '1 day' END AND e.enrolled_at + interval '1 minute'
  ORDER BY s.created_at DESC
  LIMIT 1;

  RETURN jsonb_build_object('appointment', v_appt, 'form', v_form);
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.workflow_closer(p_id uuid) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  e record;
  v_run uuid;
  v_user uuid;
BEGIN
  SELECT en.contact_id, en.sub_account_id, en.enrolled_at, w.trigger INTO e
  FROM public.workflow_enrollments en JOIN public.workflows w ON w.id = en.workflow_id
  WHERE en.id = p_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  v_run := app.workflow_run_appointment(p_id);
  IF v_run IS NOT NULL THEN
    SELECT coalesce(a.assigned_user_id, c.owner_user_id) INTO v_user
    FROM public.appointments a JOIN public.calendars c ON c.id = a.calendar_id AND c.sub_account_id = a.sub_account_id
    WHERE a.id = v_run AND a.sub_account_id = e.sub_account_id AND a.contact_id = e.contact_id;
    RETURN v_user;
  END IF;

  SELECT coalesce(a.assigned_user_id, c.owner_user_id) INTO v_user
  FROM public.appointments a
  JOIN public.calendars c ON c.id = a.calendar_id AND c.sub_account_id = a.sub_account_id
  WHERE a.sub_account_id = e.sub_account_id AND a.contact_id = e.contact_id
    AND a.status IN ('booked', 'pending_payment', 'completed', 'no_show')
    AND coalesce(a.assigned_user_id, c.owner_user_id) IS NOT NULL
  -- Upcoming booked ones first (soonest), then past ones (latest).
  ORDER BY (a.status IN ('booked', 'pending_payment') AND a.ends_at > now()) DESC,
    CASE WHEN a.status IN ('booked', 'pending_payment') AND a.ends_at > now() THEN a.starts_at END ASC,
    a.starts_at DESC
  LIMIT 1;
  RETURN v_user;
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.workflow_set_appointment_status(p_id uuid, p_calendars text[], p_status text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE e record; t jsonb; refs text[] := coalesce(p_calendars, '{}'); v_id uuid; v_run uuid;
BEGIN
  IF p_status IS NULL OR p_status NOT IN ('completed', 'no_show', 'cancelled') THEN RETURN NULL; END IF;
  SELECT en.contact_id, en.sub_account_id, w.trigger INTO e
  FROM public.workflow_enrollments en JOIN public.workflows w ON w.id = en.workflow_id
  WHERE en.id = p_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  -- The booking the run is about, unless the step names other calendars.
  v_run := app.workflow_run_appointment(p_id);
  IF v_run IS NOT NULL AND (cardinality(refs) = 0
    OR EXISTS (SELECT 1 FROM public.appointments a WHERE a.id = v_run AND a.calendar_id::text = ANY (refs))) THEN
    UPDATE public.appointments a SET status = p_status
    WHERE a.id = v_run AND a.sub_account_id = e.sub_account_id AND a.contact_id = e.contact_id AND a.status = 'booked'
      AND CASE WHEN p_status = 'cancelled' THEN a.starts_at > now() ELSE a.starts_at <= now() AND a.starts_at > now() - interval '30 days' END
    RETURNING a.id INTO v_id;
    RETURN v_id;
  END IF;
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
CREATE OR REPLACE FUNCTION app.workflow_meta_context(p_id uuid, p_step_id text, p_dataset_id text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  e record; w record; c record;
  v_type text; v_dataset uuid; v_from text := 'none'; v_funnel_ds text;
  v_record jsonb := NULL;
BEGIN
  SELECT * INTO e FROM public.workflow_enrollments WHERE id = p_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO w FROM public.workflows WHERE id = e.workflow_id;
  SELECT * INTO c FROM public.contacts WHERE id = e.contact_id AND sub_account_id = e.sub_account_id;
  v_type := w.trigger ->> 'type';

  IF p_dataset_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    SELECT d.id INTO v_dataset FROM public.meta_datasets d WHERE d.id = p_dataset_id::uuid AND d.sub_account_id = e.sub_account_id;
    IF v_dataset IS NOT NULL THEN v_from := 'step'; END IF;
  ELSE
    SELECT f.settings ->> 'metaDatasetId' INTO v_funnel_ds FROM public.funnels f
    WHERE f.sub_account_id = e.sub_account_id AND (f.assets -> 'workflowIds') ? e.workflow_id::text
    ORDER BY f.created_at LIMIT 1;
    IF v_funnel_ds ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
      SELECT d.id INTO v_dataset FROM public.meta_datasets d WHERE d.id = v_funnel_ds::uuid AND d.sub_account_id = e.sub_account_id;
      IF v_dataset IS NOT NULL THEN v_from := 'funnel'; END IF;
    END IF;
  END IF;

  IF v_type IN ('form_submitted', 'form_started') THEN
    SELECT jsonb_build_object('kind', 'submission', 'id', s.id, 'at', s.created_at, 'event_id', s.tracking ->> 'event_id', 'tracking', s.tracking) INTO v_record
    FROM public.form_submissions s
    WHERE s.contact_id = e.contact_id AND s.sub_account_id = e.sub_account_id
      AND s.created_at BETWEEN e.enrolled_at - interval '1 day' AND e.enrolled_at + interval '1 minute'
    ORDER BY (s.created_at = e.enrolled_at) DESC, s.created_at DESC LIMIT 1;
  ELSIF v_type = 'order_paid' THEN
    SELECT jsonb_build_object('kind', 'order', 'id', o.id, 'at', o.paid_at, 'amount', o.amount, 'currency', o.currency, 'tracking', o.tracking) INTO v_record
    FROM public.orders o
    WHERE o.contact_id = e.contact_id AND o.sub_account_id = e.sub_account_id AND o.status = 'paid'
      AND o.paid_at BETWEEN e.enrolled_at - interval '1 day' AND e.enrolled_at + interval '1 minute'
    ORDER BY (o.paid_at = e.enrolled_at) DESC, o.paid_at DESC LIMIT 1;
  ELSIF v_type = 'appointment_booked' THEN
    SELECT jsonb_build_object('kind', 'appointment', 'id', a.id, 'at', a.created_at, 'tracking', a.tracking) INTO v_record
    FROM public.appointments a
    WHERE a.contact_id = e.contact_id AND a.sub_account_id = e.sub_account_id
      AND CASE WHEN e.appointment_id IS NULL THEN a.created_at BETWEEN e.enrolled_at - interval '1 day' AND e.enrolled_at + interval '1 minute' ELSE a.id = e.appointment_id END
    ORDER BY (a.created_at = e.enrolled_at) DESC, a.created_at DESC LIMIT 1;
  ELSIF v_type = 'webinar_registered' THEN
    SELECT jsonb_build_object('kind', 'webinar_registration', 'id', r.id, 'at', r.registered_at, 'tracking', r.tracking) INTO v_record
    FROM public.webinar_registrations r
    WHERE r.contact_id = e.contact_id AND r.sub_account_id = e.sub_account_id
      AND r.registered_at BETWEEN e.enrolled_at - interval '1 day' AND e.enrolled_at + interval '1 minute'
    ORDER BY (r.registered_at = e.enrolled_at) DESC, r.registered_at DESC LIMIT 1;
  ELSIF v_type = 'subscription_trial_started' THEN
    SELECT jsonb_build_object('kind', 'subscription', 'id', s.id, 'at', s.created_at, 'tracking', s.tracking) INTO v_record
    FROM public.subscriptions s
    WHERE s.contact_id = e.contact_id AND s.sub_account_id = e.sub_account_id
      AND s.created_at BETWEEN e.enrolled_at - interval '1 day' AND e.enrolled_at + interval '1 minute'
    ORDER BY (s.created_at = e.enrolled_at) DESC, s.created_at DESC LIMIT 1;
  END IF;

  RETURN jsonb_build_object(
    'enrollment_id', e.id, 'workflow_id', e.workflow_id, 'contact_id', e.contact_id, 'sub_account_id', e.sub_account_id,
    'trigger_type', v_type, 'trigger_at', e.enrolled_at,
    'dataset_id', v_dataset, 'dataset_from', v_from,
    'contact', CASE WHEN c.id IS NULL THEN NULL ELSE jsonb_build_object('email', c.email, 'phone', c.phone, 'first_name', c.first_name, 'last_name', c.last_name, 'custom_fields', c.custom_fields) END,
    'record', v_record,
    'failures', (SELECT count(*)::int FROM public.meta_event_log l WHERE l.enrollment_id = e.id AND l.step_id = p_step_id AND l.status = 'failed'),
    'sent', EXISTS (SELECT 1 FROM public.meta_event_log l WHERE l.enrollment_id = e.id AND l.step_id = p_step_id AND l.status = 'sent'));
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.workflow_create_opportunity(p_id uuid, p_pipeline_id uuid, p_stage_id uuid, p_title text, p_value numeric) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  e record; v_trigger jsonb; v_amount bigint; v_currency text; v_id uuid; v_allow boolean; v_open record; v_value numeric;
BEGIN
  SELECT * INTO e FROM public.workflow_enrollments WHERE id = p_id;
  IF NOT FOUND THEN RETURN NULL; END IF;

  IF coalesce(p_value, 0) <= 0 THEN
    SELECT w.trigger INTO v_trigger FROM public.workflows w WHERE w.id = e.workflow_id;
    IF v_trigger ->> 'type' = 'order_paid' THEN
      SELECT o.amount, o.currency INTO v_amount, v_currency FROM public.orders o
      WHERE o.sub_account_id = e.sub_account_id AND o.contact_id = e.contact_id AND o.status = 'paid'
        AND o.paid_at >= e.enrolled_at - interval '1 day'
        AND (app.trigger_ref_ok(v_trigger, 'productId', o.product_id::text)
          OR (o.bump_product_id IS NOT NULL AND app.trigger_ref_ok(v_trigger, 'productId', o.bump_product_id::text)))
      ORDER BY o.paid_at DESC LIMIT 1;
    ELSIF v_trigger ->> 'type' = 'appointment_booked' THEN
      SELECT p.amount, p.currency INTO v_amount, v_currency
      FROM public.appointments a
      JOIN public.calendars c ON c.id = a.calendar_id AND c.sub_account_id = a.sub_account_id
      JOIN public.products p ON p.id = c.product_id AND p.sub_account_id = c.sub_account_id
      WHERE a.sub_account_id = e.sub_account_id AND a.contact_id = e.contact_id
        AND CASE WHEN e.appointment_id IS NULL THEN a.created_at >= e.enrolled_at - interval '1 day' ELSE a.id = e.appointment_id END
        AND app.trigger_ref_ok(v_trigger, 'calendarId', a.calendar_id::text)
      ORDER BY a.created_at DESC LIMIT 1;
    END IF;

    IF v_amount IS NULL OR v_amount <= 0 THEN
      SELECT p.amount, p.currency INTO v_amount, v_currency
      FROM public.funnels f
      JOIN public.products p ON p.sub_account_id = f.sub_account_id AND p.id::text = coalesce(
        (SELECT s.ref_id::text FROM public.funnel_steps s
          WHERE s.funnel_id = f.id AND s.kind = 'checkout' AND s.ref_id IS NOT NULL ORDER BY s.position LIMIT 1),
        nullif(f.settings ->> 'offerProductId', ''),
        nullif(f.assets ->> 'productId', ''))
      WHERE f.sub_account_id = e.sub_account_id
        AND jsonb_typeof(f.assets -> 'workflowIds') = 'array'
        AND f.assets -> 'workflowIds' ? e.workflow_id::text
      ORDER BY f.created_at LIMIT 1;
    END IF;
  END IF;

  v_value := CASE WHEN coalesce(p_value, 0) > 0 THEN p_value WHEN v_amount > 0 THEN round(v_amount / 100.0, 2) ELSE 0 END;
  v_currency := CASE WHEN coalesce(p_value, 0) <= 0 AND v_amount > 0 THEN upper(coalesce(v_currency, 'INR')) ELSE 'INR' END;

  -- Duplicate deals off (the default): the contact's open deal in this pipeline is used instead of a second one. It
  -- moves to the step's stage only when that is further along, and takes the value when it has none.
  SELECT p.allow_duplicate_deals INTO v_allow FROM public.pipelines p WHERE p.id = p_pipeline_id AND p.sub_account_id = e.sub_account_id;
  IF v_allow IS FALSE THEN
    PERFORM pg_advisory_xact_lock(hashtext('deal:' || p_pipeline_id::text || ':' || e.contact_id::text));
    SELECT o.id, cur.position AS cur_pos,
      (SELECT t.position FROM public.pipeline_stages t WHERE t.id = p_stage_id AND t.pipeline_id = p_pipeline_id) AS new_pos
    INTO v_open
    FROM public.opportunities o JOIN public.pipeline_stages cur ON cur.id = o.stage_id
    WHERE o.pipeline_id = p_pipeline_id AND o.contact_id = e.contact_id AND o.status = 'open'
    ORDER BY o.created_at DESC LIMIT 1;
    IF v_open.id IS NOT NULL THEN
      UPDATE public.opportunities SET
        stage_id = CASE WHEN v_open.new_pos > v_open.cur_pos THEN p_stage_id ELSE stage_id END,
        value = CASE WHEN value <= 0 AND v_value > 0 THEN v_value ELSE value END,
        currency = CASE WHEN value <= 0 AND v_value > 0 THEN v_currency ELSE currency END
      WHERE id = v_open.id;
      RETURN v_open.id;
    END IF;
  END IF;

  INSERT INTO public.opportunities (agency_id, sub_account_id, pipeline_id, stage_id, contact_id, title, value, currency)
  VALUES (e.agency_id, e.sub_account_id, p_pipeline_id, p_stage_id, e.contact_id, left(p_title, 200), v_value, v_currency)
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint
-- Bookings keep the email they were made with: that's who gets the invite (the contact's own may differ).
CREATE OR REPLACE FUNCTION app.book_appointment(p_calendar_id uuid, p_starts_at timestamp with time zone, p_contact jsonb, p_notes text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  c record;
  v_ends timestamptz;
  v_contact uuid;
  v_id uuid;
  v_paid boolean;
  v_email text := nullif(lower(trim(p_contact ->> 'email')), '');
  v_phone text := nullif(trim(p_contact ->> 'phone'), '');
  v_answers jsonb := CASE WHEN jsonb_typeof(p_contact -> 'answers') = 'array' THEN p_contact -> 'answers' ELSE '[]'::jsonb END;
  v_answer_text text;
BEGIN
  -- Answers to the booking questions (checked by the server): [{id, label, value}], kept small.
  IF jsonb_array_length(v_answers) > 10 OR length(v_answers::text) > 12000 THEN
    RAISE EXCEPTION 'too many answers' USING ERRCODE = '22023';
  END IF;
  SELECT string_agg(left(x ->> 'label', 200) || ': ' || left(x ->> 'value', 2000), E'\n') INTO v_answer_text
  FROM jsonb_array_elements(v_answers) x WHERE coalesce(x ->> 'value', '') <> '';
  SELECT * INTO c FROM public.calendars WHERE id = p_calendar_id AND status = 'active';
  IF NOT FOUND THEN RAISE EXCEPTION 'calendar not available' USING ERRCODE = 'P0002'; END IF;
  v_paid := c.product_id IS NOT NULL;
  IF v_paid AND app.calendar_payable_product(c.id) IS NULL THEN RAISE EXCEPTION 'payment not available' USING ERRCODE = 'P0004'; END IF;
  IF p_starts_at < now() + make_interval(mins => c.min_notice_minutes) - interval '1 minute'
     OR p_starts_at > now() + make_interval(days => c.max_days_ahead + 1) THEN
    RAISE EXCEPTION 'outside booking window' USING ERRCODE = '22023';
  END IF;
  IF v_email IS NULL AND v_phone IS NULL THEN
    RAISE EXCEPTION 'email or phone required' USING ERRCODE = '22023';
  END IF;
  IF v_paid AND v_email IS NULL THEN
    RAISE EXCEPTION 'email required for payment' USING ERRCODE = 'P0005';
  END IF;
  IF cardinality(c.blocked_tags) > 0 AND EXISTS (
    SELECT 1 FROM public.contacts ct
    WHERE ct.sub_account_id = c.sub_account_id AND ct.tags && c.blocked_tags
      AND ((v_email IS NOT NULL AND lower(ct.email) = v_email) OR (v_phone IS NOT NULL AND ct.phone = v_phone))
  ) THEN
    RAISE EXCEPTION 'not eligible to book' USING ERRCODE = 'P0003';
  END IF;
  v_ends := p_starts_at + make_interval(mins => app.booking_duration(c.id, p_contact));

  PERFORM pg_advisory_xact_lock(hashtextextended(p_calendar_id::text, 0));
  PERFORM app.release_booking_holds(c.id);
  -- A group calendar's bookings at exactly this time share it (up to the seats); any other overlap takes the slot.
  IF EXISTS (
    SELECT 1 FROM public.appointments a
    WHERE a.calendar_id = c.id AND a.status IN ('booked', 'pending_payment')
      AND tstzrange(a.starts_at - make_interval(mins => c.buffer_minutes), a.ends_at + make_interval(mins => coalesce(c.buffer_before_minutes, c.buffer_minutes)))
          && tstzrange(p_starts_at, v_ends)
      AND (c.seats_per_slot = 1 OR a.starts_at <> p_starts_at OR a.ends_at <> v_ends)
  ) OR (c.seats_per_slot > 1 AND (
    SELECT count(*) FROM public.appointments a
    WHERE a.calendar_id = c.id AND a.status IN ('booked', 'pending_payment') AND a.starts_at = p_starts_at AND a.ends_at = v_ends
  ) >= c.seats_per_slot) THEN
    RAISE EXCEPTION 'slot taken' USING ERRCODE = '23P01';
  END IF;

  v_contact := app.upsert_public_contact(c.agency_id, c.sub_account_id, p_contact, c.tags, 'Booking: ' || c.name);
  IF c.seats_per_slot > 1 AND EXISTS (
    SELECT 1 FROM public.appointments a
    WHERE a.calendar_id = c.id AND a.contact_id = v_contact AND a.status IN ('booked', 'pending_payment') AND a.starts_at = p_starts_at
  ) THEN
    RAISE EXCEPTION 'already booked' USING ERRCODE = 'P0006';
  END IF;
  INSERT INTO public.appointments (agency_id, sub_account_id, calendar_id, contact_id, starts_at, ends_at, notes, source, status, answers, booker_email, booker_name)
  VALUES (c.agency_id, c.sub_account_id, c.id, v_contact, p_starts_at, v_ends, left(nullif(trim(p_notes), ''), 2000), 'booking page',
    CASE WHEN v_paid THEN 'pending_payment' ELSE 'booked' END, v_answers,
    left(v_email, 320), left(nullif(trim(concat_ws(' ', p_contact ->> 'first_name', p_contact ->> 'last_name')), ''), 200))
  RETURNING id INTO v_id;
  INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
  VALUES (c.agency_id, c.sub_account_id, v_contact,
    left('Booked "' || c.name || '" for ' || to_char(p_starts_at AT TIME ZONE c.timezone, 'Dy DD Mon YYYY, HH12:MI AM') || ' (' || c.timezone || ')'
      || CASE WHEN v_paid THEN ', awaiting payment' ELSE '' END
      || coalesce(E'\n\n' || v_answer_text, '')
      || coalesce(E'\n\n' || nullif(trim(p_notes), ''), ''), 4000));
  RETURN v_id;
END;
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.book_team_appointment(p_calendar_id uuid, p_starts_at timestamp with time zone, p_contact jsonb, p_notes text, p_member_ids uuid[])
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  c record;
  v_ends timestamptz;
  v_contact uuid;
  v_user uuid;
  v_id uuid;
  v_paid boolean;
  v_email text := nullif(lower(trim(p_contact ->> 'email')), '');
  v_phone text := nullif(trim(p_contact ->> 'phone'), '');
  v_answers jsonb := CASE WHEN jsonb_typeof(p_contact -> 'answers') = 'array' THEN p_contact -> 'answers' ELSE '[]'::jsonb END;
  v_answer_text text;
BEGIN
  -- Answers to the booking questions (checked by the server): [{id, label, value}], kept small.
  IF jsonb_array_length(v_answers) > 10 OR length(v_answers::text) > 12000 THEN
    RAISE EXCEPTION 'too many answers' USING ERRCODE = '22023';
  END IF;
  SELECT string_agg(left(x ->> 'label', 200) || ': ' || left(x ->> 'value', 2000), E'\n') INTO v_answer_text
  FROM jsonb_array_elements(v_answers) x WHERE coalesce(x ->> 'value', '') <> '';
  SELECT * INTO c FROM public.calendars WHERE id = p_calendar_id AND status = 'active' AND kind = 'round_robin';
  IF NOT FOUND THEN RAISE EXCEPTION 'calendar not available' USING ERRCODE = 'P0002'; END IF;
  v_paid := c.product_id IS NOT NULL;
  IF v_paid AND app.calendar_payable_product(c.id) IS NULL THEN RAISE EXCEPTION 'payment not available' USING ERRCODE = 'P0004'; END IF;
  IF p_starts_at < now() + make_interval(mins => c.min_notice_minutes) - interval '1 minute'
     OR p_starts_at > now() + make_interval(days => c.max_days_ahead + 1) THEN
    RAISE EXCEPTION 'outside booking window' USING ERRCODE = '22023';
  END IF;
  IF v_email IS NULL AND v_phone IS NULL THEN
    RAISE EXCEPTION 'email or phone required' USING ERRCODE = '22023';
  END IF;
  IF v_paid AND v_email IS NULL THEN
    RAISE EXCEPTION 'email required for payment' USING ERRCODE = 'P0005';
  END IF;
  IF cardinality(c.blocked_tags) > 0 AND EXISTS (
    SELECT 1 FROM public.contacts ct
    WHERE ct.sub_account_id = c.sub_account_id AND ct.tags && c.blocked_tags
      AND ((v_email IS NOT NULL AND lower(ct.email) = v_email) OR (v_phone IS NOT NULL AND ct.phone = v_phone))
  ) THEN
    RAISE EXCEPTION 'not eligible to book' USING ERRCODE = 'P0003';
  END IF;
  v_ends := p_starts_at + make_interval(mins => app.booking_duration(c.id, p_contact));
  PERFORM app.release_booking_holds(c.id);
  v_user := app.pick_calendar_member(c.id, p_starts_at, v_ends, coalesce(p_member_ids, '{}'), NULL, NULL);
  IF v_user IS NULL THEN RAISE EXCEPTION 'slot taken' USING ERRCODE = '23P01'; END IF;

  v_contact := app.upsert_public_contact(c.agency_id, c.sub_account_id, p_contact, c.tags, 'Booking: ' || c.name);
  INSERT INTO public.appointments (agency_id, sub_account_id, calendar_id, contact_id, starts_at, ends_at, notes, source, assigned_user_id, status, answers, booker_email, booker_name)
  VALUES (c.agency_id, c.sub_account_id, c.id, v_contact, p_starts_at, v_ends, left(nullif(trim(p_notes), ''), 2000), 'booking page', v_user,
    CASE WHEN v_paid THEN 'pending_payment' ELSE 'booked' END, v_answers,
    left(v_email, 320), left(nullif(trim(concat_ws(' ', p_contact ->> 'first_name', p_contact ->> 'last_name')), ''), 200))
  RETURNING id INTO v_id;
  INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
  VALUES (c.agency_id, c.sub_account_id, v_contact,
    left('Booked "' || c.name || '" for ' || to_char(p_starts_at AT TIME ZONE c.timezone, 'Dy DD Mon YYYY, HH12:MI AM') || ' (' || c.timezone || ')'
      || ' with ' || coalesce((SELECT nullif(p.full_name, '') FROM public.profiles p WHERE p.id = v_user), (SELECT p.email FROM public.profiles p WHERE p.id = v_user), 'the team')
      || CASE WHEN v_paid THEN ', awaiting payment' ELSE '' END
      || coalesce(E'\n\n' || v_answer_text, '')
      || coalesce(E'\n\n' || nullif(trim(p_notes), ''), ''), 4000));
  RETURN v_id;
END;
$function$;
--> statement-breakpoint
-- The booking for the Google / Outlook sync, now with who to invite.
DROP FUNCTION app.get_appointment_for_sync(uuid);
--> statement-breakpoint
CREATE FUNCTION app.get_appointment_for_sync(p_appointment_id uuid)
RETURNS TABLE (id uuid, calendar_id uuid, status text, starts_at timestamptz, ends_at timestamptz, notes text, external_event_id text,
  calendar_name text, location text, contact_name text, contact_email text, contact_phone text,
  host_user_id uuid, meeting_link text, meeting_url text, external_owner_user_id uuid,
  meeting_provider text, meeting_external_id text, meeting_host_user_id uuid, timezone text,
  event_title text, contact_first_name text, contact_last_name text,
  source text, host_name text, calendar_kind text, invite_booker boolean, extra_invitees text[], booker_email text, booker_name text, copy_event_id text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT a.id, a.calendar_id, a.status, a.starts_at, a.ends_at, a.notes, a.external_event_id, c.name, c.location,
    nullif(trim(concat_ws(' ', ct.first_name, ct.last_name)), ''), ct.email, ct.phone,
    h.id, c.meeting_link, a.meeting_url, a.external_owner_user_id,
    a.meeting_provider, a.meeting_external_id, a.meeting_host_user_id, c.timezone,
    c.event_title, nullif(trim(ct.first_name), ''), nullif(trim(ct.last_name), ''),
    a.source, nullif(trim(p.full_name), ''), c.kind, c.invite_booker, c.extra_invitees, a.booker_email, a.booker_name, a.copy_event_id
  FROM public.appointments a
  JOIN public.calendars c ON c.id = a.calendar_id
  CROSS JOIN LATERAL (SELECT CASE WHEN c.kind = 'round_robin' THEN a.assigned_user_id ELSE c.owner_user_id END AS id) h
  LEFT JOIN public.profiles p ON p.id = h.id
  LEFT JOIN public.contacts ct ON ct.id = a.contact_id
  WHERE a.id = p_appointment_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.get_appointment_for_sync(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.get_appointment_for_sync(uuid) TO app_service;
--> statement-breakpoint
CREATE FUNCTION app.set_appointment_copy_event(p_appointment_id uuid, p_event_id text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.appointments SET copy_event_id = left(p_event_id, 1024) WHERE id = p_appointment_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.set_appointment_copy_event(uuid, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.set_appointment_copy_event(uuid, text) TO app_service;
--> statement-breakpoint
-- Whose calendar a connection is, so its owner isn't invited to a copy of their own booking.
CREATE FUNCTION app.calendar_connection_email(p_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce((SELECT c.account_email FROM public.calendar_connections c WHERE c.id = p_id),
    (SELECT c.account_email FROM public.user_calendar_connections c WHERE c.id = p_id),
    (SELECT c.account_email FROM public.user_meeting_connections c WHERE c.id = p_id));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.calendar_connection_email(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.calendar_connection_email(uuid) TO app_service;
