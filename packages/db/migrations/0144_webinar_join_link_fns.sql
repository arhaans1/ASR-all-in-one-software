-- Tracked webinar join link (/w/join/<webinar>): people who come through it are marked as attended
-- (and start "Attended a webinar" automations) when the session is open, then go to the room: the
-- outside link (Zoom, Meet…) when the webinar has one, otherwise our own room.

-- Join through a signed registration. state: early (more than 15 minutes before the start), open, ended.
CREATE FUNCTION app.webinar_join(p_registration_id uuid, p_webinar_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record; w record; v_state text;
BEGIN
  SELECT * INTO r FROM public.webinar_registrations WHERE id = p_registration_id AND webinar_id = p_webinar_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO w FROM public.webinars WHERE id = r.webinar_id;
  v_state := CASE
    WHEN w.kind = 'live' AND w.live_state ->> 'status' = 'live' THEN 'open'
    WHEN w.kind = 'live' AND w.live_state ->> 'status' = 'ended' THEN 'ended'
    WHEN now() < r.session_at - interval '15 minutes' THEN 'early'
    WHEN now() > r.session_at + make_interval(mins => w.duration_minutes) THEN 'ended'
    ELSE 'open' END;
  IF v_state = 'open' THEN
    UPDATE public.webinar_registrations SET last_seen_at = now() WHERE id = r.id;
    IF r.attended_at IS NULL THEN
      UPDATE public.webinar_registrations SET attended_at = now() WHERE id = r.id;
      INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
      VALUES (r.agency_id, r.sub_account_id, r.contact_id, 'Attended the webinar "' || w.title || '"' || CASE WHEN w.join_url IS NOT NULL THEN ' (joined through the link)' ELSE '' END);
      PERFORM app.enroll_contact(r.sub_account_id, r.contact_id, 'webinar_attended', w.id::text, NULL);
    END IF;
  END IF;
  RETURN jsonb_build_object('state', v_state, 'join_url', w.join_url, 'webinar_id', w.id, 'session_at', r.session_at);
END; $$;
--> statement-breakpoint

-- Someone without a link types their email on the join page. Their registration for this webinar
-- (the session nearest to now) when they have one; otherwise they become a contact and are
-- registered for the live session. Returns the registration, or NULL when there's no session to
-- join (an evergreen webinar they never registered for: the app sends them to the registration page).
CREATE FUNCTION app.webinar_join_by_email(p_webinar_id uuid, p_contact jsonb, p_password_hash text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE w record; v_contact uuid; v_id uuid; v_email text := nullif(lower(trim(p_contact ->> 'email')), '');
BEGIN
  SELECT * INTO w FROM public.webinars WHERE id = p_webinar_id AND status = 'published';
  IF NOT FOUND THEN RAISE EXCEPTION 'webinar not available' USING ERRCODE = 'P0002'; END IF;
  IF v_email IS NULL THEN RAISE EXCEPTION 'email required' USING ERRCODE = '22023'; END IF;
  v_contact := app.match_contact(w.sub_account_id, v_email, NULL);
  IF v_contact IS NOT NULL THEN
    SELECT r.id INTO v_id FROM public.webinar_registrations r
    WHERE r.webinar_id = w.id AND r.contact_id = v_contact
    ORDER BY abs(extract(epoch FROM r.session_at - now())) LIMIT 1;
    IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  END IF;
  IF w.kind <> 'live' OR w.starts_at IS NULL THEN RETURN NULL; END IF;
  IF w.password_hash IS NOT NULL AND p_password_hash IS DISTINCT FROM w.password_hash THEN
    RAISE EXCEPTION 'wrong password' USING ERRCODE = '28P01';
  END IF;
  v_contact := app.upsert_public_contact(w.agency_id, w.sub_account_id, p_contact, w.tags, 'Webinar: ' || w.title);
  INSERT INTO public.webinar_registrations (agency_id, sub_account_id, webinar_id, contact_id, session_at, origin)
  VALUES (w.agency_id, w.sub_account_id, w.id, v_contact, w.starts_at, 'join link')
  ON CONFLICT (webinar_id, contact_id, session_at) DO NOTHING
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    SELECT r.id INTO v_id FROM public.webinar_registrations r WHERE r.webinar_id = w.id AND r.contact_id = v_contact AND r.session_at = w.starts_at;
    RETURN v_id;
  END IF;
  INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
  VALUES (w.agency_id, w.sub_account_id, v_contact, 'Registered for the webinar "' || w.title || '" on the join page');
  PERFORM app.enroll_contact(w.sub_account_id, v_contact, 'webinar_registered', w.id::text, NULL);
  RETURN v_id;
END; $$;
--> statement-breakpoint

-- The room for a signed link also says when the webinar is held elsewhere (the room page then
-- sends people through the tracked join link).
CREATE OR REPLACE FUNCTION app.webinar_room(p_registration_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('registration_id', r.id, 'session_at', r.session_at, 'attended_at', r.attended_at,
    'first_name', c.first_name, 'last_name', c.last_name, 'max_offset_seconds', r.max_offset_seconds,
    'votes', coalesce((SELECT jsonb_object_agg(v.poll_id, v.choice) FROM public.webinar_poll_votes v WHERE v.registration_id = r.id), '{}'::jsonb),
    'webinar', jsonb_build_object('id', w.id, 'title', w.title, 'description', w.description, 'kind', w.kind,
      'video_url', w.video_url, 'join_url', w.join_url, 'duration_minutes', w.duration_minutes, 'timezone', w.timezone, 'offer', w.offer, 'replay_hours', w.replay_hours,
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

-- Merge values for a funnel's published pages now carry the linked webinar, for the tracked join link.
CREATE OR REPLACE FUNCTION app.published_page_values(p_page_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'custom_values', coalesce((SELECT jsonb_object_agg(cv.key, cv.value) FROM public.custom_values cv
                               WHERE cv.sub_account_id = p.sub_account_id
                                 AND p.published_content::text ~ ('custom_values\.' || cv.key || '([^a-z0-9_]|$)')), '{}'::jsonb),
    'funnel', (SELECT jsonb_build_object('name', f.name, 'type', f.type, 'settings', f.settings, 'webinar_id', f.assets ->> 'webinarId')
               FROM public.funnel_steps fs JOIN public.funnels f ON f.id = fs.funnel_id
               WHERE fs.page_id = p.id LIMIT 1))
  FROM public.pages p
  WHERE p.id = p_page_id AND p.published_content IS NOT NULL;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.webinar_join(uuid, uuid), app.webinar_join_by_email(uuid, jsonb, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.webinar_join(uuid, uuid), app.webinar_join_by_email(uuid, jsonb, text) TO app_service;
