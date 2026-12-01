-- Webinars: registration (server), room, attendance, offer clicks, reminders.
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.webinars FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.webinars FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.webinars ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY webinars_select ON public.webinars FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'webinars'));
--> statement-breakpoint
CREATE POLICY webinars_write ON public.webinars FOR ALL TO authenticated USING (app.can_manage_sub_account(sub_account_id)) WITH CHECK (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
ALTER TABLE public.webinar_registrations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE TRIGGER audit AFTER DELETE ON public.webinar_registrations FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
REVOKE INSERT, UPDATE, TRUNCATE ON public.webinar_registrations FROM anon, authenticated;
--> statement-breakpoint
CREATE POLICY webinar_registrations_select ON public.webinar_registrations FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'webinars'));
--> statement-breakpoint
CREATE POLICY webinar_registrations_delete ON public.webinar_registrations FOR DELETE TO authenticated USING (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint

-- New automation triggers: registered for / attended a webinar.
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

-- ── Server-only (app_service) ────────────────────────────────────────────────────────

CREATE FUNCTION app.get_public_webinar(p_webinar_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('id', w.id, 'sub_account_id', w.sub_account_id, 'title', w.title, 'description', w.description, 'kind', w.kind,
    'status', w.status, 'duration_minutes', w.duration_minutes, 'timezone', w.timezone, 'starts_at', w.starts_at, 'daily_times', to_jsonb(w.daily_times),
    'business_name', s.name, 'branding', a.branding)
  FROM public.webinars w JOIN public.sub_accounts s ON s.id = w.sub_account_id JOIN public.agencies a ON a.id = w.agency_id
  WHERE w.id = p_webinar_id;
$$;
--> statement-breakpoint
-- Registers a visitor for a session (the app has checked the session is one of the webinar's times).
CREATE FUNCTION app.register_webinar(p_webinar_id uuid, p_contact jsonb, p_session_at timestamptz, p_origin text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE w record; v_contact uuid; v_id uuid;
BEGIN
  SELECT * INTO w FROM public.webinars WHERE id = p_webinar_id AND status = 'published';
  IF NOT FOUND THEN RAISE EXCEPTION 'webinar not available' USING ERRCODE = 'P0002'; END IF;
  IF p_session_at < now() - make_interval(mins => w.duration_minutes) OR p_session_at > now() + interval '60 days'
     OR (w.kind = 'live' AND p_session_at IS DISTINCT FROM w.starts_at) THEN
    RAISE EXCEPTION 'session not available' USING ERRCODE = '22023';
  END IF;
  IF nullif(trim(p_contact ->> 'email'), '') IS NULL THEN RAISE EXCEPTION 'email required' USING ERRCODE = '22023'; END IF;
  v_contact := app.upsert_public_contact(w.agency_id, w.sub_account_id, p_contact, w.tags, 'Webinar: ' || w.title);
  INSERT INTO public.webinar_registrations (agency_id, sub_account_id, webinar_id, contact_id, session_at, origin)
  VALUES (w.agency_id, w.sub_account_id, w.id, v_contact, p_session_at, left(p_origin, 200))
  ON CONFLICT (webinar_id, contact_id, session_at) DO UPDATE SET origin = coalesce(excluded.origin, public.webinar_registrations.origin)
  RETURNING id INTO v_id;
  INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
  VALUES (w.agency_id, w.sub_account_id, v_contact, 'Registered for the webinar "' || w.title || '" (' || to_char(p_session_at AT TIME ZONE w.timezone, 'Dy DD Mon, HH12:MI AM') || ')');
  PERFORM app.enroll_contact(w.sub_account_id, v_contact, 'webinar_registered', w.id::text, NULL);
  RETURN v_id;
END; $$;
--> statement-breakpoint
-- The room for a registration (after the app checks the signed room link).
CREATE FUNCTION app.webinar_room(p_registration_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('registration_id', r.id, 'session_at', r.session_at, 'attended_at', r.attended_at,
    'first_name', c.first_name, 'webinar', jsonb_build_object('id', w.id, 'title', w.title, 'description', w.description, 'kind', w.kind,
      'video_url', w.video_url, 'duration_minutes', w.duration_minutes, 'timezone', w.timezone, 'offer', w.offer, 'replay_hours', w.replay_hours,
      'business_name', s.name, 'branding', a.branding))
  FROM public.webinar_registrations r
  JOIN public.webinars w ON w.id = r.webinar_id
  JOIN public.contacts c ON c.id = r.contact_id
  JOIN public.sub_accounts s ON s.id = r.sub_account_id
  JOIN public.agencies a ON a.id = r.agency_id
  WHERE r.id = p_registration_id;
$$;
--> statement-breakpoint
-- Marks attendance (once, during the session) and offer clicks; both can start automations.
CREATE FUNCTION app.webinar_track(p_registration_id uuid, p_event text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record; w record;
BEGIN
  SELECT * INTO r FROM public.webinar_registrations WHERE id = p_registration_id FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT * INTO w FROM public.webinars WHERE id = r.webinar_id;
  IF p_event = 'seen' THEN
    UPDATE public.webinar_registrations SET last_seen_at = now() WHERE id = r.id;
    IF r.attended_at IS NULL AND now() >= r.session_at - interval '5 minutes' AND now() <= r.session_at + make_interval(mins => w.duration_minutes) THEN
      UPDATE public.webinar_registrations SET attended_at = now() WHERE id = r.id;
      INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body) VALUES (r.agency_id, r.sub_account_id, r.contact_id, 'Attended the webinar "' || w.title || '"');
      PERFORM app.enroll_contact(r.sub_account_id, r.contact_id, 'webinar_attended', w.id::text, NULL);
    END IF;
  ELSIF p_event = 'offer' AND r.offer_clicked_at IS NULL THEN
    UPDATE public.webinar_registrations SET offer_clicked_at = now() WHERE id = r.id;
    INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body) VALUES (r.agency_id, r.sub_account_id, r.contact_id, 'Clicked the offer in the webinar "' || w.title || '"');
  END IF;
END; $$;
--> statement-breakpoint
-- Reminder emails that are due: confirmation (right away), 1 hour before, and at the start.
CREATE FUNCTION app.webinar_due_reminders(p_limit int)
RETURNS TABLE (registration_id uuid, sub_account_id uuid, contact_id uuid, kind text, email text, first_name text, title text, session_at timestamptz, timezone text, origin text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT r.id, r.sub_account_id, r.contact_id, k.kind, c.email, c.first_name, w.title, r.session_at, w.timezone, r.origin
  FROM public.webinar_registrations r
  JOIN public.webinars w ON w.id = r.webinar_id AND w.status = 'published'
  JOIN public.contacts c ON c.id = r.contact_id AND c.email IS NOT NULL
  CROSS JOIN LATERAL (VALUES ('confirmation'), ('1h'), ('start')) k(kind)
  WHERE NOT (k.kind = ANY (r.reminders_sent))
    AND CASE k.kind
      WHEN 'confirmation' THEN r.registered_at > now() - interval '1 day' AND r.session_at > now() + interval '15 minutes'
      WHEN '1h' THEN now() BETWEEN r.session_at - interval '65 minutes' AND r.session_at - interval '10 minutes' AND r.registered_at < r.session_at - interval '70 minutes'
      ELSE now() BETWEEN r.session_at - interval '2 minutes' AND r.session_at + interval '15 minutes' END
  ORDER BY r.session_at
  LIMIT least(greatest(p_limit, 1), 200);
$$;
--> statement-breakpoint
CREATE FUNCTION app.webinar_mark_reminder(p_registration_id uuid, p_kind text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.webinar_registrations SET reminders_sent = array_append(reminders_sent, p_kind)
  WHERE id = p_registration_id AND NOT (p_kind = ANY (reminders_sent));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.get_public_webinar(uuid), app.register_webinar(uuid, jsonb, timestamptz, text), app.webinar_room(uuid),
  app.webinar_track(uuid, text), app.webinar_due_reminders(int), app.webinar_mark_reminder(uuid, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.get_public_webinar(uuid), app.register_webinar(uuid, jsonb, timestamptz, text), app.webinar_room(uuid),
  app.webinar_track(uuid, text), app.webinar_due_reminders(int), app.webinar_mark_reminder(uuid, text) TO app_service;
