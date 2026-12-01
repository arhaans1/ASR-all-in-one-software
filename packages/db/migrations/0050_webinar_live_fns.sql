-- Live webinars (WebinarJam-style): live chat, Q&A, host pushes, realtime "something changed" pings.

ALTER TABLE public.webinar_live_messages ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE TRIGGER audit AFTER UPDATE OR DELETE ON public.webinar_live_messages FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
REVOKE UPDATE, TRUNCATE ON public.webinar_live_messages FROM anon, authenticated;
--> statement-breakpoint
GRANT UPDATE (pinned, highlighted, hidden) ON public.webinar_live_messages TO authenticated;
--> statement-breakpoint
CREATE POLICY webinar_live_messages_select ON public.webinar_live_messages FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'webinars'));
--> statement-breakpoint
-- The team writes as themselves only (attendees write through the server).
CREATE POLICY webinar_live_messages_insert ON public.webinar_live_messages FOR INSERT TO authenticated
  WITH CHECK (app.has_module(sub_account_id, 'webinars') AND author_user_id = (SELECT auth.uid()) AND registration_id IS NULL);
--> statement-breakpoint
CREATE POLICY webinar_live_messages_update ON public.webinar_live_messages FOR UPDATE TO authenticated
  USING (app.has_module(sub_account_id, 'webinars')) WITH CHECK (app.has_module(sub_account_id, 'webinars'));
--> statement-breakpoint
CREATE POLICY webinar_live_messages_delete ON public.webinar_live_messages FOR DELETE TO authenticated USING (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint

-- "Something changed" ping on the webinar's realtime channel (Supabase Realtime broadcast). The
-- message carries no data: rooms refetch through the server. Skipped where Realtime isn't installed.
CREATE FUNCTION app.webinar_ping(p_webinar_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_topic text;
BEGIN
  IF to_regprocedure('realtime.send(jsonb, text, text, boolean)') IS NULL THEN RETURN; END IF;
  SELECT live_topic INTO v_topic FROM public.webinars WHERE id = p_webinar_id;
  IF v_topic IS NULL THEN RETURN; END IF;
  BEGIN
    EXECUTE 'SELECT realtime.send($1, $2, $3, false)' USING jsonb_build_object('at', now()), 'changed', 'webinar-' || v_topic;
  EXCEPTION WHEN OTHERS THEN
    NULL; -- a missed ping only delays the update until the next poll
  END;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.on_webinar_live_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF TG_TABLE_NAME = 'webinars' THEN
    IF NEW.live_state IS DISTINCT FROM OLD.live_state THEN PERFORM app.webinar_ping(NEW.id); END IF;
  ELSE
    PERFORM app.webinar_ping(NEW.webinar_id);
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER live_ping AFTER INSERT OR UPDATE ON public.webinar_live_messages FOR EACH ROW EXECUTE FUNCTION app.on_webinar_live_change();
--> statement-breakpoint
CREATE TRIGGER live_ping AFTER UPDATE OF live_state ON public.webinars FOR EACH ROW EXECUTE FUNCTION app.on_webinar_live_change();
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.webinar_ping(uuid), app.on_webinar_live_change() FROM public, authenticated, anon;
--> statement-breakpoint

-- ── Server-only (app_service) ────────────────────────────────────────────────────────

-- What a live room needs since a point in time: the host's state, new messages (public ones and
-- this attendee's own private answers), the number of people in the room, and the channel name.
CREATE FUNCTION app.webinar_live_feed(p_registration_id uuid, p_after timestamptz) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'state', w.live_state,
    'topic', w.live_topic,
    'now', now(),
    'viewers', (SELECT count(*) FROM public.webinar_registrations x WHERE x.webinar_id = w.id AND x.session_at = r.session_at AND x.last_seen_at > now() - interval '75 seconds'),
    'messages', coalesce((
      SELECT jsonb_agg(jsonb_build_object('id', m.id, 'name', m.author_name, 'kind', m.kind, 'body', m.body, 'host', m.author_user_id IS NOT NULL,
        'me', m.registration_id = r.id, 'reply_to', m.reply_to, 'private', m.private, 'pinned', m.pinned, 'highlighted', m.highlighted,
        'hidden', m.hidden, 'created_at', m.created_at) ORDER BY m.created_at)
      FROM public.webinar_live_messages m
      WHERE m.webinar_id = w.id AND m.session_at = r.session_at
        AND (p_after IS NULL OR m.created_at > p_after OR m.pinned)
        AND (m.kind = 'chat' OR m.registration_id = r.id
             OR (m.kind = 'answer' AND (NOT m.private OR EXISTS (SELECT 1 FROM public.webinar_live_messages q WHERE q.id = m.reply_to AND q.registration_id = r.id))))
        AND (NOT m.hidden OR m.registration_id = r.id)
    ), '[]'::jsonb))
  FROM public.webinar_registrations r JOIN public.webinars w ON w.id = r.webinar_id
  WHERE r.id = p_registration_id;
$$;
--> statement-breakpoint
-- An attendee sends a chat message or a question (not when muted or when chat is off; rate limited).
CREATE FUNCTION app.webinar_live_post(p_registration_id uuid, p_body text, p_kind text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record; w record; c record; v_id uuid; v_recent int; v_chat text;
BEGIN
  SELECT * INTO r FROM public.webinar_registrations WHERE id = p_registration_id;
  IF NOT FOUND OR nullif(trim(p_body), '') IS NULL OR p_kind NOT IN ('chat', 'question') THEN RETURN NULL; END IF;
  SELECT * INTO w FROM public.webinars WHERE id = r.webinar_id;
  IF coalesce(w.live_state -> 'muted', '[]'::jsonb) ? r.id::text THEN RAISE EXCEPTION 'muted' USING ERRCODE = '42501'; END IF;
  v_chat := coalesce(w.live_state ->> 'chat', 'on');
  IF p_kind = 'chat' AND v_chat <> 'on' THEN RAISE EXCEPTION 'chat off' USING ERRCODE = '42501'; END IF;
  SELECT count(*) INTO v_recent FROM public.webinar_live_messages WHERE registration_id = r.id AND created_at > now() - interval '10 seconds';
  IF v_recent >= 4 THEN RETURN NULL; END IF;
  SELECT first_name, last_name INTO c FROM public.contacts WHERE id = r.contact_id;
  INSERT INTO public.webinar_live_messages (agency_id, sub_account_id, webinar_id, session_at, registration_id, author_name, kind, body)
  VALUES (r.agency_id, r.sub_account_id, r.webinar_id, r.session_at, r.id,
    left(coalesce(nullif(trim(concat_ws(' ', c.first_name, left(c.last_name, 1))), ''), 'Attendee'), 60), p_kind, left(trim(p_body), 1000))
  RETURNING id INTO v_id;
  UPDATE public.webinar_registrations SET last_seen_at = now() WHERE id = r.id;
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
      'live_state', w.live_state, 'live_topic', w.live_topic,
      -- After a live session: its public chat, for the replay (replica replay).
      'live_chat', CASE WHEN w.kind = 'live' AND w.live_state ->> 'status' = 'ended' THEN coalesce((
        SELECT jsonb_agg(jsonb_build_object('name', m.author_name, 'body', m.body, 'host', m.author_user_id IS NOT NULL, 'created_at', m.created_at) ORDER BY m.created_at)
        FROM public.webinar_live_messages m WHERE m.webinar_id = w.id AND m.session_at = r.session_at AND m.kind = 'chat' AND NOT m.hidden), '[]'::jsonb) ELSE '[]'::jsonb END,
      'business_name', s.name, 'branding', a.branding))
  FROM public.webinar_registrations r
  JOIN public.webinars w ON w.id = r.webinar_id
  JOIN public.contacts c ON c.id = r.contact_id
  JOIN public.sub_accounts s ON s.id = r.sub_account_id
  JOIN public.agencies a ON a.id = r.agency_id
  WHERE r.id = p_registration_id;
$$;
--> statement-breakpoint
-- Attendance for live webinars follows the host: in the room while the host is live counts.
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
  ELSIF p_event = 'handout' AND r.handout_clicked_at IS NULL THEN
    UPDATE public.webinar_registrations SET handout_clicked_at = now() WHERE id = r.id;
  END IF;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.webinar_live_feed(uuid, timestamptz), app.webinar_live_post(uuid, text, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.webinar_live_feed(uuid, timestamptz), app.webinar_live_post(uuid, text, text) TO app_service;
