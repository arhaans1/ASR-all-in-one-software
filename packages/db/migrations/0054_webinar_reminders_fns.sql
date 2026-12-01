-- Webinar automations: "missed the webinar" and "clicked the offer". Reminder settings in the due list.
CREATE OR REPLACE FUNCTION app.enroll_contact(p_sub_account_id uuid, p_contact_id uuid, p_type text, p_ref text, p_tag text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record;
BEGIN
  -- The same event may complete other runs first (exit goals).
  PERFORM app.exit_workflows(p_sub_account_id, p_contact_id, p_type, p_tag);
  FOR r IN
    SELECT w.id, w.agency_id FROM public.workflows w
    WHERE w.sub_account_id = p_sub_account_id AND w.status = 'active' AND w.trigger ->> 'type' = p_type
      AND CASE p_type
        WHEN 'form_submitted' THEN coalesce(w.trigger ->> 'formId', '') IN ('', p_ref)
        WHEN 'appointment_booked' THEN coalesce(w.trigger ->> 'calendarId', '') IN ('', p_ref)
        WHEN 'order_paid' THEN coalesce(w.trigger ->> 'productId', '') IN ('', p_ref)
        WHEN 'tag_added' THEN lower(w.trigger ->> 'tag') = lower(p_tag)
        WHEN 'webinar_registered' THEN coalesce(w.trigger ->> 'webinarId', '') IN ('', p_ref)
        WHEN 'webinar_attended' THEN coalesce(w.trigger ->> 'webinarId', '') IN ('', p_ref)
        WHEN 'webinar_missed' THEN coalesce(w.trigger ->> 'webinarId', '') IN ('', p_ref)
        WHEN 'webinar_offer_clicked' THEN coalesce(w.trigger ->> 'webinarId', '') IN ('', p_ref)
        ELSE true END
  LOOP
    WITH ins AS (
      INSERT INTO public.workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id)
      VALUES (r.agency_id, p_sub_account_id, r.id, p_contact_id)
      ON CONFLICT (workflow_id, contact_id) WHERE status = 'active' DO NOTHING
      RETURNING id
    )
    INSERT INTO public.workflow_events (agency_id, sub_account_id, workflow_id, enrollment_id, contact_id, kind, detail)
    SELECT r.agency_id, p_sub_account_id, r.id, ins.id, p_contact_id, 'enrolled', p_type FROM ins;
  END LOOP;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.webinar_track(p_registration_id uuid, p_event text, p_offset int) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record; w record; v_live boolean;
BEGIN
  SELECT * INTO r FROM public.webinar_registrations WHERE id = p_registration_id FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT * INTO w FROM public.webinars WHERE id = r.webinar_id;
  v_live := CASE WHEN w.kind = 'live' AND w.live_state ? 'status' THEN w.live_state ->> 'status' = 'live'
    ELSE now() >= r.session_at - interval '5 minutes' AND now() <= r.session_at + make_interval(mins => w.duration_minutes) END;
  IF p_event = 'seen' THEN
    UPDATE public.webinar_registrations SET last_seen_at = now(),
      watch_seconds = least(watch_seconds + 30, w.duration_minutes * 60 * 3),
      max_offset_seconds = greatest(max_offset_seconds, least(greatest(coalesce(p_offset, 0), 0), w.duration_minutes * 60 * 2)),
      replay_at = CASE WHEN NOT v_live AND now() > r.session_at THEN coalesce(replay_at, now()) ELSE replay_at END
    WHERE id = r.id;
    IF r.attended_at IS NULL AND v_live THEN
      UPDATE public.webinar_registrations SET attended_at = now() WHERE id = r.id;
      INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body) VALUES (r.agency_id, r.sub_account_id, r.contact_id, 'Attended the webinar "' || w.title || '"');
      PERFORM app.enroll_contact(r.sub_account_id, r.contact_id, 'webinar_attended', w.id::text, NULL);
    END IF;
  ELSIF p_event = 'offer' AND r.offer_clicked_at IS NULL THEN
    UPDATE public.webinar_registrations SET offer_clicked_at = now() WHERE id = r.id;
    INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body) VALUES (r.agency_id, r.sub_account_id, r.contact_id, 'Clicked the offer in the webinar "' || w.title || '"');
    PERFORM app.enroll_contact(r.sub_account_id, r.contact_id, 'webinar_offer_clicked', w.id::text, NULL);
  ELSIF p_event = 'handout' AND r.handout_clicked_at IS NULL THEN
    UPDATE public.webinar_registrations SET handout_clicked_at = now() WHERE id = r.id;
  END IF;
END; $$;
--> statement-breakpoint
-- No-shows: once a session is over (live: the host ended it), registrants who never came in are
-- noted and start "Missed a webinar" automations. Only sessions from the last 3 days.
CREATE FUNCTION app.webinar_mark_missed(p_limit int) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record; v_n int := 0;
BEGIN
  FOR r IN
    SELECT x.id, x.agency_id, x.sub_account_id, x.contact_id, w.id AS webinar_id, w.title
    FROM public.webinar_registrations x JOIN public.webinars w ON w.id = x.webinar_id
    WHERE x.attended_at IS NULL AND NOT ('missed' = ANY (x.reminders_sent))
      AND x.session_at > now() - interval '3 days'
      AND CASE WHEN w.kind = 'live' AND w.live_state ? 'status'
        THEN w.live_state ->> 'status' = 'ended' AND (w.live_state ->> 'endedAt')::timestamptz < now() - interval '5 minutes'
        ELSE x.session_at + make_interval(mins => w.duration_minutes + 5) < now() END
    ORDER BY x.session_at
    LIMIT least(greatest(p_limit, 1), 500)
    FOR UPDATE OF x SKIP LOCKED
  LOOP
    UPDATE public.webinar_registrations SET reminders_sent = array_append(reminders_sent, 'missed') WHERE id = r.id;
    INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body) VALUES (r.agency_id, r.sub_account_id, r.contact_id, 'Missed the webinar "' || r.title || '"');
    PERFORM app.enroll_contact(r.sub_account_id, r.contact_id, 'webinar_missed', r.webinar_id::text, NULL);
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END; $$;
--> statement-breakpoint
DROP FUNCTION app.webinar_due_reminders(int);
--> statement-breakpoint
CREATE FUNCTION app.webinar_due_reminders(p_limit int)
RETURNS TABLE (registration_id uuid, sub_account_id uuid, contact_id uuid, kind text, email text, first_name text, title text, session_at timestamptz, timezone text, origin text, attended boolean, viewer_timezone text, settings jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT r.id, r.sub_account_id, r.contact_id, k.kind, c.email, c.first_name, w.title, r.session_at, w.timezone, r.origin, r.attended_at IS NOT NULL, r.viewer_timezone, w.reminders
  FROM public.webinar_registrations r
  JOIN public.webinars w ON w.id = r.webinar_id AND w.status = 'published'
  JOIN public.contacts c ON c.id = r.contact_id AND c.email IS NOT NULL
  CROSS JOIN LATERAL (VALUES ('confirmation'), ('24h'), ('1h'), ('15m'), ('start'), ('replay')) k(kind)
  WHERE NOT (k.kind = ANY (r.reminders_sent))
    AND CASE k.kind
      WHEN 'confirmation' THEN r.registered_at > now() - interval '1 day' AND r.session_at > now() + interval '15 minutes'
      WHEN '24h' THEN now() BETWEEN r.session_at - interval '25 hours' AND r.session_at - interval '20 hours' AND r.registered_at < r.session_at - interval '26 hours'
      WHEN '1h' THEN now() BETWEEN r.session_at - interval '65 minutes' AND r.session_at - interval '10 minutes' AND r.registered_at < r.session_at - interval '70 minutes'
      WHEN '15m' THEN now() BETWEEN r.session_at - interval '16 minutes' AND r.session_at - interval '5 minutes' AND r.registered_at < r.session_at - interval '20 minutes'
      WHEN 'start' THEN now() BETWEEN r.session_at - interval '2 minutes' AND r.session_at + interval '15 minutes' AND r.registered_at < r.session_at - interval '3 minutes'
      ELSE w.replay_hours > 0 AND now() BETWEEN r.session_at + make_interval(mins => w.duration_minutes + 5) AND r.session_at + make_interval(mins => w.duration_minutes) + interval '3 hours' END
  ORDER BY r.session_at
  LIMIT least(greatest(p_limit, 1), 200);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.webinar_mark_missed(int), app.webinar_due_reminders(int) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.webinar_mark_missed(int), app.webinar_due_reminders(int) TO app_service;
