-- Webinar parity (EverWebinar / WebinarJam): polls, attendee questions, watch tracking, more reminders.

-- Poll votes: written only by the server for a signed room link; the team reads them.
ALTER TABLE public.webinar_poll_votes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE TRIGGER audit AFTER DELETE ON public.webinar_poll_votes FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
REVOKE INSERT, UPDATE, TRUNCATE ON public.webinar_poll_votes FROM anon, authenticated;
--> statement-breakpoint
CREATE POLICY webinar_poll_votes_select ON public.webinar_poll_votes FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'webinars'));
--> statement-breakpoint
CREATE POLICY webinar_poll_votes_delete ON public.webinar_poll_votes FOR DELETE TO authenticated USING (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint

-- Questions: attendees ask through the server; the team answers or hides them.
ALTER TABLE public.webinar_questions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.webinar_questions FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER UPDATE OR DELETE ON public.webinar_questions FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
REVOKE INSERT, UPDATE, TRUNCATE ON public.webinar_questions FROM anon, authenticated;
--> statement-breakpoint
GRANT UPDATE (answer, answered_at, answered_by, hidden) ON public.webinar_questions TO authenticated;
--> statement-breakpoint
CREATE POLICY webinar_questions_select ON public.webinar_questions FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'webinars'));
--> statement-breakpoint
CREATE POLICY webinar_questions_update ON public.webinar_questions FOR UPDATE TO authenticated
  USING (app.has_module(sub_account_id, 'webinars')) WITH CHECK (app.has_module(sub_account_id, 'webinars'));
--> statement-breakpoint
CREATE POLICY webinar_questions_delete ON public.webinar_questions FOR DELETE TO authenticated USING (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint

-- ── Server-only (app_service) ────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION app.get_public_webinar(p_webinar_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('id', w.id, 'sub_account_id', w.sub_account_id, 'title', w.title, 'description', w.description, 'kind', w.kind,
    'status', w.status, 'duration_minutes', w.duration_minutes, 'timezone', w.timezone, 'starts_at', w.starts_at, 'daily_times', to_jsonb(w.daily_times),
    'schedule', w.schedule, 'has_password', w.password_hash IS NOT NULL, 'host', w.room -> 'hostName', 'replay_hours', w.replay_hours,
    'business_name', s.name, 'branding', a.branding)
  FROM public.webinars w JOIN public.sub_accounts s ON s.id = w.sub_account_id JOIN public.agencies a ON a.id = w.agency_id
  WHERE w.id = p_webinar_id;
$$;
--> statement-breakpoint
DROP FUNCTION app.register_webinar(uuid, jsonb, timestamptz, text);
--> statement-breakpoint
-- Registers a visitor for a session (the app has checked the session is one the webinar offers).
-- p_password_hash: sha256 of the password the visitor typed, when the webinar has one.
CREATE FUNCTION app.register_webinar(p_webinar_id uuid, p_contact jsonb, p_session_at timestamptz, p_origin text, p_password_hash text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE w record; v_contact uuid; v_id uuid;
BEGIN
  SELECT * INTO w FROM public.webinars WHERE id = p_webinar_id AND status = 'published';
  IF NOT FOUND THEN RAISE EXCEPTION 'webinar not available' USING ERRCODE = 'P0002'; END IF;
  IF w.password_hash IS NOT NULL AND p_password_hash IS DISTINCT FROM w.password_hash THEN
    RAISE EXCEPTION 'wrong password' USING ERRCODE = '28P01';
  END IF;
  IF p_session_at < now() - make_interval(mins => w.duration_minutes) OR p_session_at > now() + interval '60 days'
     OR (w.kind = 'live' AND p_session_at IS DISTINCT FROM w.starts_at) THEN
    RAISE EXCEPTION 'session not available' USING ERRCODE = '22023';
  END IF;
  IF nullif(trim(p_contact ->> 'email'), '') IS NULL THEN RAISE EXCEPTION 'email required' USING ERRCODE = '22023'; END IF;
  v_contact := app.upsert_public_contact(w.agency_id, w.sub_account_id, p_contact, w.tags, 'Webinar: ' || w.title);
  INSERT INTO public.webinar_registrations (agency_id, sub_account_id, webinar_id, contact_id, session_at, origin, viewer_timezone)
  VALUES (w.agency_id, w.sub_account_id, w.id, v_contact, p_session_at, left(p_origin, 200), left(nullif(p_contact ->> 'timezone', ''), 60))
  ON CONFLICT (webinar_id, contact_id, session_at) DO UPDATE SET origin = coalesce(excluded.origin, public.webinar_registrations.origin)
  RETURNING id INTO v_id;
  INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
  VALUES (w.agency_id, w.sub_account_id, v_contact, 'Registered for the webinar "' || w.title || '" (' || to_char(p_session_at AT TIME ZONE w.timezone, 'Dy DD Mon, HH12:MI AM') || ')');
  PERFORM app.enroll_contact(w.sub_account_id, v_contact, 'webinar_registered', w.id::text, NULL);
  RETURN v_id;
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.webinar_room(p_registration_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('registration_id', r.id, 'session_at', r.session_at, 'attended_at', r.attended_at,
    'first_name', c.first_name, 'last_name', c.last_name, 'max_offset_seconds', r.max_offset_seconds,
    'votes', coalesce((SELECT jsonb_object_agg(v.poll_id, v.choice) FROM public.webinar_poll_votes v WHERE v.registration_id = r.id), '{}'::jsonb),
    'webinar', jsonb_build_object('id', w.id, 'title', w.title, 'description', w.description, 'kind', w.kind,
      'video_url', w.video_url, 'duration_minutes', w.duration_minutes, 'timezone', w.timezone, 'offer', w.offer, 'replay_hours', w.replay_hours,
      'schedule', w.schedule, 'room', w.room, 'interactions', w.interactions, 'starts_at', w.starts_at, 'daily_times', to_jsonb(w.daily_times),
      'business_name', s.name, 'branding', a.branding))
  FROM public.webinar_registrations r
  JOIN public.webinars w ON w.id = r.webinar_id
  JOIN public.contacts c ON c.id = r.contact_id
  JOIN public.sub_accounts s ON s.id = r.sub_account_id
  JOIN public.agencies a ON a.id = r.agency_id
  WHERE r.id = p_registration_id;
$$;
--> statement-breakpoint
DROP FUNCTION app.webinar_track(uuid, text);
--> statement-breakpoint
-- Attendance and watch time (a "seen" beat every 30 seconds with the position), offer and handout clicks.
CREATE FUNCTION app.webinar_track(p_registration_id uuid, p_event text, p_offset int) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record; w record; v_live boolean;
BEGIN
  SELECT * INTO r FROM public.webinar_registrations WHERE id = p_registration_id FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT * INTO w FROM public.webinars WHERE id = r.webinar_id;
  v_live := now() >= r.session_at - interval '5 minutes' AND now() <= r.session_at + make_interval(mins => w.duration_minutes);
  IF p_event = 'seen' THEN
    UPDATE public.webinar_registrations SET last_seen_at = now(),
      watch_seconds = least(watch_seconds + 30, w.duration_minutes * 60 * 3),
      max_offset_seconds = greatest(max_offset_seconds, least(greatest(coalesce(p_offset, 0), 0), w.duration_minutes * 60)),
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
  ELSIF p_event = 'handout' AND r.handout_clicked_at IS NULL THEN
    UPDATE public.webinar_registrations SET handout_clicked_at = now() WHERE id = r.id;
  END IF;
END; $$;
--> statement-breakpoint
-- An attendee answers a poll (once); returns the counts per option so far.
CREATE FUNCTION app.webinar_vote(p_registration_id uuid, p_poll_id text, p_choice int) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record; w record; v_options int;
BEGIN
  SELECT * INTO r FROM public.webinar_registrations WHERE id = p_registration_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO w FROM public.webinars WHERE id = r.webinar_id;
  SELECT jsonb_array_length(i -> 'options') INTO v_options FROM jsonb_array_elements(w.interactions) i WHERE i ->> 'type' = 'poll' AND i ->> 'id' = p_poll_id;
  IF v_options IS NULL OR p_choice < 0 OR p_choice >= v_options THEN RETURN NULL; END IF;
  INSERT INTO public.webinar_poll_votes (agency_id, sub_account_id, webinar_id, registration_id, poll_id, choice)
  VALUES (r.agency_id, r.sub_account_id, r.webinar_id, r.id, p_poll_id, p_choice)
  ON CONFLICT (registration_id, poll_id) DO NOTHING;
  RETURN (SELECT coalesce(jsonb_object_agg(choice, n), '{}'::jsonb) FROM (SELECT choice, count(*) n FROM public.webinar_poll_votes WHERE webinar_id = r.webinar_id AND poll_id = p_poll_id GROUP BY choice) x);
END; $$;
--> statement-breakpoint
-- An attendee asks a question in the room.
CREATE FUNCTION app.webinar_ask(p_registration_id uuid, p_body text, p_at int) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record; v_id uuid; v_recent int;
BEGIN
  SELECT * INTO r FROM public.webinar_registrations WHERE id = p_registration_id;
  IF NOT FOUND OR nullif(trim(p_body), '') IS NULL THEN RETURN NULL; END IF;
  SELECT count(*) INTO v_recent FROM public.webinar_questions WHERE registration_id = r.id AND created_at > now() - interval '1 minute';
  IF v_recent >= 5 THEN RETURN NULL; END IF;
  INSERT INTO public.webinar_questions (agency_id, sub_account_id, webinar_id, registration_id, session_at, at_second, body)
  VALUES (r.agency_id, r.sub_account_id, r.webinar_id, r.id, r.session_at, greatest(coalesce(p_at, 0), 0), left(trim(p_body), 1000))
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint
-- The attendee's own questions with the team's answers.
CREATE FUNCTION app.webinar_my_questions(p_registration_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', q.id, 'body', q.body, 'answer', q.answer, 'at_second', q.at_second, 'created_at', q.created_at) ORDER BY q.created_at), '[]'::jsonb)
  FROM public.webinar_questions q WHERE q.registration_id = p_registration_id AND NOT q.hidden;
$$;
--> statement-breakpoint
DROP FUNCTION app.webinar_due_reminders(int);
--> statement-breakpoint
-- Reminder emails that are due: confirmation, 24 hours, 1 hour and 15 minutes before, at the start,
-- and a replay email after the session (different words for attended and missed).
CREATE FUNCTION app.webinar_due_reminders(p_limit int)
RETURNS TABLE (registration_id uuid, sub_account_id uuid, contact_id uuid, kind text, email text, first_name text, title text, session_at timestamptz, timezone text, origin text, attended boolean, viewer_timezone text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT r.id, r.sub_account_id, r.contact_id, k.kind, c.email, c.first_name, w.title, r.session_at, w.timezone, r.origin, r.attended_at IS NOT NULL, r.viewer_timezone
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
REVOKE ALL ON FUNCTION app.register_webinar(uuid, jsonb, timestamptz, text, text), app.webinar_track(uuid, text, int), app.webinar_vote(uuid, text, int),
  app.webinar_ask(uuid, text, int), app.webinar_my_questions(uuid), app.webinar_due_reminders(int) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.register_webinar(uuid, jsonb, timestamptz, text, text), app.webinar_track(uuid, text, int), app.webinar_vote(uuid, text, int),
  app.webinar_ask(uuid, text, int), app.webinar_my_questions(uuid), app.webinar_due_reminders(int) TO app_service;
