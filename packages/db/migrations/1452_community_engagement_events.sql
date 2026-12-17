-- Community Phase 5 (docs/COMMUNITY.md "Event RSVPs and live rooms", "Replays", "Challenges", "Feed widgets",
-- "Engagement analytics"): the portal's functions for events, live rooms, challenges, recordings and feed widgets, the
-- upgrade funnel, and RSVP-only reminders.
--
-- Every member function is SECURITY DEFINER, granted to app_service only (called after the signed student session),
-- and checks membership itself: an event through its group (app.community_is_member, which keeps to the portal in
-- view), a challenge through the portal (app.student_has_access). Points go through app.points_award / points_reverse
-- (1451), keyed per member so one member's change never touches another's.

-- ── Events ──────────────────────────────────────────────────────────────────────────────────────────────────────
-- One start of an event (a repeating one's dates), or null when it isn't one.
CREATE FUNCTION app.event_start(p_event_id uuid, p_at timestamptz) RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT o.at FROM public.community_events ev JOIN public.sub_accounts s ON s.id = ev.sub_account_id
  CROSS JOIN LATERAL app.event_occurrences(ev.starts_at, ev.duration_minutes, ev.repeat, ev.repeat_until, ev.skipped_dates, s.timezone,
    p_at - interval '1 minute', p_at + interval '1 minute') AS o(at)
  WHERE ev.id = p_event_id AND o.at = p_at;
$$;
--> statement-breakpoint
-- An event as members see it, at one start, with RSVPs and my own state.
CREATE FUNCTION app.event_card(p_event_id uuid, p_at timestamptz, p_contact_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('id', ev.id, 'community_id', cm.id, 'community_name', cm.name, 'title', ev.title, 'description', ev.description,
    'starts_at', p_at, 'ends_at', p_at + make_interval(mins => ev.duration_minutes), 'duration_minutes', ev.duration_minutes,
    'location', CASE WHEN ev.join_type = 'youtube_live' THEN NULL ELSE ev.location END, 'join_type', ev.join_type,
    'cover_url', ev.cover_url, 'series_label', ev.series_label, 'repeat', ev.repeat, 'repeat_until', ev.repeat_until,
    'skipped_dates', to_jsonb(ev.skipped_dates), 'series_starts_at', ev.starts_at,
    'has_youtube', ev.join_type = 'youtube_live' AND ev.youtube_url IS NOT NULL,
    'replay_url', CASE WHEN p_at + make_interval(mins => ev.duration_minutes) <= now() THEN ev.replay_url END,
    'live', now() >= p_at AND now() < p_at + make_interval(mins => ev.duration_minutes),
    'ended', p_at + make_interval(mins => ev.duration_minutes) <= now(),
    'rsvp_enabled', ev.rsvp_enabled, 'rsvp_limit', ev.rsvp_limit,
    'rsvps', (SELECT count(*) FROM public.community_event_rsvps r WHERE r.event_id = ev.id AND r.occurs_at = p_at),
    'going', EXISTS (SELECT 1 FROM public.community_event_rsvps r WHERE r.event_id = ev.id AND r.occurs_at = p_at AND r.contact_id = p_contact_id),
    'attended', EXISTS (SELECT 1 FROM public.community_event_attendance a WHERE a.event_id = ev.id AND a.occurs_at = p_at AND a.contact_id = p_contact_id))
  FROM public.community_events ev JOIN public.communities cm ON cm.id = ev.community_id WHERE ev.id = p_event_id;
$$;
--> statement-breakpoint
-- The Calendar's Upcoming (now and the next 120 days, soonest first) or Completed (the last 120 days, latest first)
-- tab: up to 100 starts, a repeating event once per date.
CREATE FUNCTION app.student_event_list(p_sub_account_id uuid, p_contact_id uuid, p_scope text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('timezone', (SELECT s.timezone FROM public.sub_accounts s WHERE s.id = p_sub_account_id),
    'events', coalesce(jsonb_agg(app.event_card(x.id, x.at, p_contact_id) ORDER BY
      CASE WHEN p_scope = 'past' THEN -extract(epoch FROM x.at) ELSE extract(epoch FROM x.at) END, x.id), '[]'::jsonb))
  FROM (
    SELECT ev.id, o.at FROM public.community_events ev
    JOIN public.communities cm ON cm.id = ev.community_id AND cm.status = 'published'
    JOIN public.sub_accounts s ON s.id = ev.sub_account_id
    CROSS JOIN LATERAL app.event_occurrences(ev.starts_at, ev.duration_minutes, ev.repeat, ev.repeat_until, ev.skipped_dates, s.timezone,
      CASE WHEN p_scope = 'past' THEN now() - interval '120 days' ELSE now() END,
      CASE WHEN p_scope = 'past' THEN now() ELSE now() + interval '120 days' END) AS o(at)
    WHERE ev.sub_account_id = p_sub_account_id
      AND CASE WHEN p_scope = 'past' THEN o.at + make_interval(mins => ev.duration_minutes) <= now() ELSE o.at + make_interval(mins => ev.duration_minutes) > now() END
      AND app.community_is_member(p_sub_account_id, p_contact_id, cm.id)
    ORDER BY CASE WHEN p_scope = 'past' THEN -extract(epoch FROM o.at) ELSE extract(epoch FROM o.at) END, ev.id
    LIMIT 100) x;
$$;
--> statement-breakpoint
-- One event's page: the start asked for (else the next, else the latest), its next dates, and whether the room is open
-- (15 minutes before until an hour after).
CREATE FUNCTION app.student_event(p_sub_account_id uuid, p_contact_id uuid, p_event_id uuid, p_at timestamptz) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE ev record; v_at timestamptz; v_tz text;
BEGIN
  SELECT e.*, s.timezone AS tz INTO ev FROM public.community_events e JOIN public.communities cm ON cm.id = e.community_id AND cm.status = 'published'
  JOIN public.sub_accounts s ON s.id = e.sub_account_id WHERE e.id = p_event_id AND e.sub_account_id = p_sub_account_id;
  IF NOT FOUND OR NOT app.community_is_member(p_sub_account_id, p_contact_id, ev.community_id) THEN RETURN NULL; END IF;
  v_at := CASE WHEN p_at IS NOT NULL THEN app.event_start(p_event_id, p_at) END;
  IF v_at IS NULL THEN
    SELECT min(o.at) INTO v_at FROM app.event_occurrences(ev.starts_at, ev.duration_minutes, ev.repeat, ev.repeat_until, ev.skipped_dates, ev.tz,
      now(), now() + interval '400 days') AS o(at);
  END IF;
  IF v_at IS NULL THEN
    SELECT max(o.at) INTO v_at FROM app.event_occurrences(ev.starts_at, ev.duration_minutes, ev.repeat, ev.repeat_until, ev.skipped_dates, ev.tz,
      greatest(ev.starts_at, now() - interval '400 days'), now()) AS o(at);
  END IF;
  IF v_at IS NULL THEN v_at := ev.starts_at; END IF;
  RETURN app.event_card(p_event_id, v_at, p_contact_id) || jsonb_build_object(
    'timezone', ev.tz,
    'room_open', now() >= v_at - interval '15 minutes' AND now() < v_at + make_interval(mins => ev.duration_minutes) + interval '1 hour',
    'next_dates', coalesce((SELECT jsonb_agg(o.at ORDER BY o.at) FROM (SELECT o.at FROM app.event_occurrences(ev.starts_at, ev.duration_minutes, ev.repeat,
        ev.repeat_until, ev.skipped_dates, ev.tz, now(), now() + interval '120 days') AS o(at) WHERE o.at <> v_at ORDER BY o.at LIMIT 5) o), '[]'::jsonb));
END; $$;
--> statement-breakpoint
-- RSVP (or not) to one future start. Full at the event's limit. Gives (or takes back) the RSVP points.
CREATE FUNCTION app.student_event_rsvp(p_sub_account_id uuid, p_contact_id uuid, p_event_id uuid, p_at timestamptz, p_going boolean) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE ev record; v_at timestamptz; v_n int; v_pts int := 0; v_key text;
BEGIN
  SELECT e.*, cm.portal_id INTO ev FROM public.community_events e JOIN public.communities cm ON cm.id = e.community_id AND cm.status = 'published'
  WHERE e.id = p_event_id AND e.sub_account_id = p_sub_account_id FOR UPDATE OF e;
  IF NOT FOUND OR NOT app.community_is_member(p_sub_account_id, p_contact_id, ev.community_id) THEN RETURN jsonb_build_object('ok', false, 'reason', 'not_found'); END IF;
  IF NOT ev.rsvp_enabled THEN RETURN jsonb_build_object('ok', false, 'reason', 'off'); END IF;
  v_at := app.event_start(p_event_id, p_at);
  IF v_at IS NULL OR v_at <= now() THEN RETURN jsonb_build_object('ok', false, 'reason', 'past'); END IF;
  v_key := p_contact_id::text || ':rsvp:' || to_char(v_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI');
  IF p_going THEN
    IF ev.rsvp_limit IS NOT NULL AND (SELECT count(*) FROM public.community_event_rsvps r WHERE r.event_id = ev.id AND r.occurs_at = v_at
        AND r.contact_id <> p_contact_id) >= ev.rsvp_limit THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'full');
    END IF;
    INSERT INTO public.community_event_rsvps (agency_id, sub_account_id, event_id, contact_id, occurs_at)
    VALUES (ev.agency_id, ev.sub_account_id, ev.id, p_contact_id, v_at) ON CONFLICT DO NOTHING;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n > 0 THEN v_pts := app.points_award(ev.portal_id, p_contact_id, 'event_rsvp', 'event', ev.id, v_key); END IF;
  ELSE
    DELETE FROM public.community_event_rsvps WHERE event_id = ev.id AND contact_id = p_contact_id AND occurs_at = v_at;
    v_pts := -app.points_reverse('event', ev.id, v_key);
  END IF;
  RETURN jsonb_build_object('ok', true, 'going', p_going, 'points', v_pts,
    'rsvps', (SELECT count(*) FROM public.community_event_rsvps r WHERE r.event_id = ev.id AND r.occurs_at = v_at));
END; $$;
--> statement-breakpoint
-- The live room's chat and questions after a time (newest 100), and whether it's live.
CREATE FUNCTION app.student_event_room(p_sub_account_id uuid, p_contact_id uuid, p_event_id uuid, p_at timestamptz, p_after timestamptz) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE ev record; v_at timestamptz;
BEGIN
  SELECT e.* INTO ev FROM public.community_events e JOIN public.communities cm ON cm.id = e.community_id AND cm.status = 'published'
  WHERE e.id = p_event_id AND e.sub_account_id = p_sub_account_id;
  IF NOT FOUND OR NOT app.community_is_member(p_sub_account_id, p_contact_id, ev.community_id) THEN RETURN NULL; END IF;
  v_at := app.event_start(p_event_id, p_at);
  IF v_at IS NULL THEN RETURN NULL; END IF;
  RETURN jsonb_build_object(
    'youtube_url', CASE WHEN ev.join_type = 'youtube_live' THEN ev.youtube_url END,
    'live', now() >= v_at AND now() < v_at + make_interval(mins => ev.duration_minutes),
    'open', now() >= v_at - interval '15 minutes' AND now() < v_at + make_interval(mins => ev.duration_minutes) + interval '1 hour',
    'messages', coalesce((SELECT jsonb_agg(jsonb_build_object('id', m.id, 'kind', m.kind, 'body', m.body, 'at', m.created_at, 'answered', m.answered,
        'mine', m.contact_id = p_contact_id, 'team', m.contact_id IS NULL,
        'name', CASE WHEN m.contact_id IS NULL THEN coalesce((SELECT nullif(btrim(p.full_name), '') FROM public.profiles p WHERE p.id = m.author_user_id), 'Team')
                     ELSE app.member_display_name(m.contact_id) END) ORDER BY m.created_at, m.id)
      FROM (SELECT * FROM public.community_event_messages m WHERE m.event_id = ev.id AND m.occurs_at = v_at AND NOT m.hidden
              AND (p_after IS NULL OR m.created_at > p_after) ORDER BY m.created_at DESC LIMIT 100) m), '[]'::jsonb));
END; $$;
--> statement-breakpoint
-- A chat message or question in an open room: 500 characters, at most one every 2 seconds and 20 a minute.
CREATE FUNCTION app.student_event_post(p_sub_account_id uuid, p_contact_id uuid, p_event_id uuid, p_at timestamptz, p_kind text, p_body text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE ev record; v_at timestamptz; v_id uuid;
BEGIN
  SELECT e.* INTO ev FROM public.community_events e JOIN public.communities cm ON cm.id = e.community_id AND cm.status = 'published'
  WHERE e.id = p_event_id AND e.sub_account_id = p_sub_account_id;
  IF NOT FOUND OR NOT app.community_is_member(p_sub_account_id, p_contact_id, ev.community_id) THEN RETURN jsonb_build_object('ok', false, 'reason', 'not_found'); END IF;
  v_at := app.event_start(p_event_id, p_at);
  IF v_at IS NULL OR now() < v_at - interval '15 minutes' OR now() >= v_at + make_interval(mins => ev.duration_minutes) + interval '1 hour' THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'closed');
  END IF;
  IF char_length(btrim(coalesce(p_body, ''))) NOT BETWEEN 1 AND 500 THEN RETURN jsonb_build_object('ok', false, 'reason', 'length'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('room:' || p_contact_id::text, 0));
  IF EXISTS (SELECT 1 FROM public.community_event_messages m WHERE m.contact_id = p_contact_id AND m.created_at > now() - interval '2 seconds')
     OR (SELECT count(*) FROM public.community_event_messages m WHERE m.contact_id = p_contact_id AND m.created_at > now() - interval '1 minute') >= 20 THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'slow_down');
  END IF;
  INSERT INTO public.community_event_messages (agency_id, sub_account_id, event_id, occurs_at, contact_id, kind, body)
  VALUES (ev.agency_id, ev.sub_account_id, ev.id, v_at, p_contact_id, CASE WHEN p_kind = 'question' THEN 'question' ELSE 'chat' END, btrim(p_body))
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('ok', true, 'id', v_id);
END; $$;
--> statement-breakpoint
-- The room's heartbeat (every 30 seconds while open): attendance time, and the attended points once a member has been
-- in the room for 2 minutes while it was live.
CREATE FUNCTION app.student_event_beat(p_sub_account_id uuid, p_contact_id uuid, p_event_id uuid, p_at timestamptz) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE ev record; v_at timestamptz; a record; v_add int; v_pts int := 0; v_live boolean;
BEGIN
  SELECT e.*, cm.portal_id INTO ev FROM public.community_events e JOIN public.communities cm ON cm.id = e.community_id AND cm.status = 'published'
  WHERE e.id = p_event_id AND e.sub_account_id = p_sub_account_id;
  IF NOT FOUND OR NOT app.community_is_member(p_sub_account_id, p_contact_id, ev.community_id) THEN RETURN NULL; END IF;
  v_at := app.event_start(p_event_id, p_at);
  IF v_at IS NULL OR now() < v_at - interval '15 minutes' OR now() >= v_at + make_interval(mins => ev.duration_minutes) + interval '1 hour' THEN
    RETURN jsonb_build_object('ok', false);
  END IF;
  v_live := now() >= v_at AND now() < v_at + make_interval(mins => ev.duration_minutes);
  SELECT * INTO a FROM public.community_event_attendance WHERE event_id = ev.id AND contact_id = p_contact_id AND occurs_at = v_at FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO public.community_event_attendance (agency_id, sub_account_id, event_id, contact_id, occurs_at)
    VALUES (ev.agency_id, ev.sub_account_id, ev.id, p_contact_id, v_at) ON CONFLICT DO NOTHING;
    PERFORM app.award_auto_badges(ev.portal_id, p_contact_id);
    RETURN jsonb_build_object('ok', true, 'points', 0);
  END IF;
  -- At most the time since the last beat, a minute at a time.
  v_add := least(60, greatest(0, extract(epoch FROM (now() - a.last_seen))::int));
  IF v_add < 10 THEN RETURN jsonb_build_object('ok', true, 'points', 0); END IF;
  UPDATE public.community_event_attendance SET last_seen = now(), seconds = least(86400, seconds + CASE WHEN v_live THEN v_add ELSE 0 END)
  WHERE event_id = ev.id AND contact_id = p_contact_id AND occurs_at = v_at RETURNING * INTO a;
  IF a.seconds >= 120 THEN
    v_pts := app.points_award(ev.portal_id, p_contact_id, 'event_attended', 'event', ev.id,
      p_contact_id::text || ':attended:' || to_char(v_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI'));
  END IF;
  RETURN jsonb_build_object('ok', true, 'points', v_pts, 'seconds', a.seconds);
END; $$;
--> statement-breakpoint
-- Recordings: past events of the member's groups that have a replay (when the portal turned the page on).
CREATE FUNCTION app.student_recordings(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN NOT coalesce((SELECT s.recordings_page FROM public.community_engagement_settings s WHERE s.portal_id = app.portal_or_first(p_sub_account_id)), false)
    THEN NULL ELSE coalesce((SELECT jsonb_agg(jsonb_build_object('id', ev.id, 'title', ev.title, 'description', left(ev.description, 300), 'cover_url', ev.cover_url,
        'replay_url', ev.replay_url, 'series_label', ev.series_label, 'starts_at', ev.starts_at, 'community_name', cm.name) ORDER BY ev.starts_at DESC)
      FROM public.community_events ev JOIN public.communities cm ON cm.id = ev.community_id AND cm.status = 'published'
      WHERE ev.sub_account_id = p_sub_account_id AND ev.replay_url IS NOT NULL AND ev.starts_at <= now()
        AND app.community_is_member(p_sub_account_id, p_contact_id, cm.id)), '[]'::jsonb) END;
$$;
--> statement-breakpoint
-- The feed widgets' settings and what they show: the next live room and the next events (the widgets themselves are
-- ready to mount; docs/COMMUNITY.md "Feed widgets").
CREATE FUNCTION app.student_feed_widgets(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_list jsonb;
BEGIN
  IF NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN RETURN NULL; END IF;
  v_list := app.student_event_list(p_sub_account_id, p_contact_id, 'upcoming') -> 'events';
  RETURN jsonb_build_object(
    'widgets', coalesce((SELECT s.widgets FROM public.community_engagement_settings s WHERE s.portal_id = app.portal_or_first(p_sub_account_id)), '{}'::jsonb),
    'next_live', (SELECT e FROM jsonb_array_elements(v_list) e WHERE e ->> 'join_type' = 'youtube_live' LIMIT 1),
    'next', (SELECT e FROM jsonb_array_elements(v_list) e LIMIT 1),
    'events', coalesce((SELECT jsonb_agg(e) FROM (SELECT e FROM jsonb_array_elements(v_list) e LIMIT 8) x(e)), '[]'::jsonb));
END; $$;
--> statement-breakpoint
-- 1163's, same columns: an event with RSVPs on reminds only the members who RSVP'd to that start.
CREATE OR REPLACE FUNCTION app.community_event_reminders_due(p_limit integer)
 RETURNS TABLE(event_id uuid, sub_account_id uuid, contact_id uuid, email text, first_name text, kind text, title text, starts_at timestamp with time zone, duration_minutes integer, location text, origin text, community_name text, business_name text, timezone text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT ev.id, ev.sub_account_id, a.contact_id, a.email, c.first_name, k.kind, ev.title, o.at, ev.duration_minutes,
    ev.location, ev.origin, cm.name, s.name, coalesce(nullif(s.timezone, ''), 'Asia/Kolkata')
  FROM public.community_events ev
  JOIN public.communities cm ON cm.id = ev.community_id AND cm.status = 'published'
  JOIN public.sub_accounts s ON s.id = ev.sub_account_id
  -- The next start within a day (a daily event has at most one more than now).
  CROSS JOIN LATERAL (SELECT min(x.at) AS at FROM app.event_occurrences(ev.starts_at, ev.duration_minutes, ev.repeat,
      ev.repeat_until, ev.skipped_dates, s.timezone, now(), now() + interval '24 hours') AS x(at) WHERE x.at > now()) o
  CROSS JOIN LATERAL unnest(ev.reminders) AS k(kind)
  CROSS JOIN LATERAL app.community_audience(cm.id) a
  JOIN public.contacts c ON c.id = a.contact_id
  WHERE o.at IS NOT NULL AND ev.starts_at <= now() + interval '24 hours'
    AND CASE k.kind WHEN '1d' THEN o.at > now() + interval '3 hours' ELSE o.at <= now() + interval '1 hour' END
    -- A course's group opens with the course.
    AND (cm.course_id IS NULL OR EXISTS (SELECT 1 FROM public.courses gc WHERE gc.id = cm.course_id AND gc.status = 'published'))
    AND app.feature_state(ev.sub_account_id, 'community') = 'enabled'
    -- RSVPs on: only the members who RSVP'd to this start.
    AND (NOT ev.rsvp_enabled OR EXISTS (SELECT 1 FROM public.community_event_rsvps r WHERE r.event_id = ev.id AND r.contact_id = a.contact_id AND r.occurs_at = o.at))
    AND NOT EXISTS (SELECT 1 FROM public.community_event_reminders r WHERE r.event_id = ev.id AND r.contact_id = a.contact_id
      AND r.kind = k.kind AND coalesce(r.occurs_at, ev.starts_at) >= o.at)
  ORDER BY o.at, ev.id, a.contact_id
  LIMIT greatest(1, least(p_limit, 500));
$function$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.event_start(uuid, timestamptz), app.event_card(uuid, timestamptz, uuid),
  app.student_event_list(uuid, uuid, text), app.student_event(uuid, uuid, uuid, timestamptz),
  app.student_event_rsvp(uuid, uuid, uuid, timestamptz, boolean), app.student_event_room(uuid, uuid, uuid, timestamptz, timestamptz),
  app.student_event_post(uuid, uuid, uuid, timestamptz, text, text), app.student_event_beat(uuid, uuid, uuid, timestamptz),
  app.student_recordings(uuid, uuid), app.student_feed_widgets(uuid, uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.event_start(uuid, timestamptz), app.event_card(uuid, timestamptz, uuid),
  app.student_event_list(uuid, uuid, text), app.student_event(uuid, uuid, uuid, timestamptz),
  app.student_event_rsvp(uuid, uuid, uuid, timestamptz, boolean), app.student_event_room(uuid, uuid, uuid, timestamptz, timestamptz),
  app.student_event_post(uuid, uuid, uuid, timestamptz, text, text), app.student_event_beat(uuid, uuid, uuid, timestamptz),
  app.student_recordings(uuid, uuid), app.student_feed_widgets(uuid, uuid) TO app_service;
--> statement-breakpoint

-- ── Challenges ──────────────────────────────────────────────────────────────────────────────────────────────────
-- The challenge's day today (1 on its first day; 0 or less before it starts).
CREATE FUNCTION app.challenge_today(p_challenge_id uuid) RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT (app.account_day(ch.sub_account_id, now()) - ch.starts_on) + 1 FROM public.community_challenges ch WHERE ch.id = p_challenge_id;
$$;
--> statement-breakpoint
-- A challenge the member can see: published, in the portal in view, and they have the portal.
CREATE FUNCTION app.student_challenge_row(p_sub_account_id uuid, p_contact_id uuid, p_challenge_id uuid) RETURNS public.community_challenges
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT ch.* FROM public.community_challenges ch
  WHERE ch.id = p_challenge_id AND ch.sub_account_id = p_sub_account_id AND ch.status = 'published' AND app.in_portal(ch.portal_id)
    AND app.portal_has_access(p_sub_account_id, p_contact_id, ch.portal_id);
$$;
--> statement-breakpoint
CREATE FUNCTION app.challenge_summary(p_challenge_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('id', ch.id, 'title', ch.title, 'description', ch.description, 'cover_url', ch.cover_url,
    'starts_on', ch.starts_on, 'days', ch.days, 'ends_on', ch.starts_on + ch.days - 1, 'today', app.challenge_today(ch.id),
    'state', CASE WHEN app.challenge_today(ch.id) < 1 THEN 'upcoming' WHEN app.challenge_today(ch.id) > ch.days THEN 'ended' ELSE 'active' END,
    'tasks', (SELECT count(*) FROM public.community_challenge_tasks t WHERE t.challenge_id = ch.id),
    'participants', (SELECT count(*) FROM public.community_challenge_members m WHERE m.challenge_id = ch.id),
    'joined', EXISTS (SELECT 1 FROM public.community_challenge_members m WHERE m.challenge_id = ch.id AND m.contact_id = p_contact_id),
    'done', (SELECT count(*) FROM public.community_challenge_checkins k WHERE k.challenge_id = ch.id AND k.contact_id = p_contact_id),
    'completed_at', (SELECT m.completed_at FROM public.community_challenge_members m WHERE m.challenge_id = ch.id AND m.contact_id = p_contact_id),
    'allow_notes', ch.allow_notes)
  FROM public.community_challenges ch WHERE ch.id = p_challenge_id;
$$;
--> statement-breakpoint
CREATE FUNCTION app.student_challenges(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN NOT app.student_has_access(p_sub_account_id, p_contact_id) THEN NULL ELSE
    coalesce((SELECT jsonb_agg(app.challenge_summary(ch.id, p_contact_id) ORDER BY ch.starts_on DESC, ch.created_at DESC)
      FROM public.community_challenges ch
      WHERE ch.sub_account_id = p_sub_account_id AND ch.status = 'published' AND ch.portal_id = app.portal_or_first(p_sub_account_id)), '[]'::jsonb) END;
$$;
--> statement-breakpoint
-- One challenge: its tasks (a task's details open on its day), my ticks, and everyone's progress (counts only; hidden
-- names show as "Anonymous").
CREATE FUNCTION app.student_challenge(p_sub_account_id uuid, p_contact_id uuid, p_challenge_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE ch public.community_challenges; v_today int;
BEGIN
  ch := app.student_challenge_row(p_sub_account_id, p_contact_id, p_challenge_id);
  IF ch.id IS NULL THEN RETURN NULL; END IF;
  v_today := app.challenge_today(ch.id);
  RETURN app.challenge_summary(ch.id, p_contact_id) || jsonb_build_object(
    'task_list', coalesce((SELECT jsonb_agg(jsonb_build_object('id', t.id, 'day', t.day, 'title', t.title, 'open', t.day <= v_today,
        'description', CASE WHEN t.day <= v_today THEN t.description END,
        'done', k.task_id IS NOT NULL, 'note', CASE WHEN ch.allow_notes THEN k.note END) ORDER BY t.day, t.position, t.created_at)
      FROM public.community_challenge_tasks t
      LEFT JOIN public.community_challenge_checkins k ON k.task_id = t.id AND k.contact_id = p_contact_id
      WHERE t.challenge_id = ch.id), '[]'::jsonb),
    'progress', coalesce((SELECT jsonb_agg(jsonb_build_object('name', app.board_name(ch.portal_id, x.contact_id, p_contact_id), 'done', x.done,
        'me', x.contact_id = p_contact_id, 'completed', x.completed_at IS NOT NULL) ORDER BY x.done DESC, x.created_at)
      FROM (SELECT m.contact_id, m.completed_at, m.created_at,
              (SELECT count(*) FROM public.community_challenge_checkins k WHERE k.challenge_id = ch.id AND k.contact_id = m.contact_id) AS done
            FROM public.community_challenge_members m WHERE m.challenge_id = ch.id ORDER BY done DESC, m.created_at LIMIT 20) x), '[]'::jsonb));
END; $$;
--> statement-breakpoint
-- Join (or leave) a challenge that hasn't ended. Leaving takes back its points.
CREATE FUNCTION app.student_challenge_join(p_sub_account_id uuid, p_contact_id uuid, p_challenge_id uuid, p_join boolean) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE ch public.community_challenges; r record; v_pts int := 0;
BEGIN
  ch := app.student_challenge_row(p_sub_account_id, p_contact_id, p_challenge_id);
  IF ch.id IS NULL THEN RETURN jsonb_build_object('ok', false, 'reason', 'not_found'); END IF;
  IF p_join THEN
    IF app.challenge_today(ch.id) > ch.days THEN RETURN jsonb_build_object('ok', false, 'reason', 'ended'); END IF;
    INSERT INTO public.community_challenge_members (agency_id, sub_account_id, challenge_id, contact_id)
    VALUES (ch.agency_id, ch.sub_account_id, ch.id, p_contact_id) ON CONFLICT DO NOTHING;
  ELSE
    FOR r IN SELECT k.task_id FROM public.community_challenge_checkins k WHERE k.challenge_id = ch.id AND k.contact_id = p_contact_id LOOP
      v_pts := v_pts - app.points_reverse('challenge_task', r.task_id, p_contact_id::text);
    END LOOP;
    v_pts := v_pts - app.points_reverse('challenge', ch.id, p_contact_id::text);
    DELETE FROM public.community_challenge_members WHERE challenge_id = ch.id AND contact_id = p_contact_id;
  END IF;
  RETURN jsonb_build_object('ok', true, 'joined', p_join, 'points', v_pts);
END; $$;
--> statement-breakpoint
-- Tick (or un-tick) a task whose day has come, until the day after the challenge ends. Joins the challenge on the
-- first tick. Every task ticked completes it (once).
CREATE FUNCTION app.student_challenge_check(p_sub_account_id uuid, p_contact_id uuid, p_challenge_id uuid, p_task_id uuid, p_done boolean, p_note text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE ch public.community_challenges; t record; v_today int; v_n int; v_pts int := 0; v_total int; v_done int; v_completed boolean := false;
BEGIN
  ch := app.student_challenge_row(p_sub_account_id, p_contact_id, p_challenge_id);
  IF ch.id IS NULL THEN RETURN jsonb_build_object('ok', false, 'reason', 'not_found'); END IF;
  SELECT * INTO t FROM public.community_challenge_tasks WHERE id = p_task_id AND challenge_id = ch.id;
  IF NOT FOUND THEN RETURN jsonb_build_object('ok', false, 'reason', 'not_found'); END IF;
  v_today := app.challenge_today(ch.id);
  IF t.day > v_today THEN RETURN jsonb_build_object('ok', false, 'reason', 'not_yet'); END IF;
  IF v_today > ch.days + 1 THEN RETURN jsonb_build_object('ok', false, 'reason', 'ended'); END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('challenge:' || ch.id::text || ':' || p_contact_id::text, 0));
  INSERT INTO public.community_challenge_members (agency_id, sub_account_id, challenge_id, contact_id)
  VALUES (ch.agency_id, ch.sub_account_id, ch.id, p_contact_id) ON CONFLICT DO NOTHING;
  IF p_done THEN
    INSERT INTO public.community_challenge_checkins (agency_id, sub_account_id, challenge_id, contact_id, task_id, day, note)
    VALUES (ch.agency_id, ch.sub_account_id, ch.id, p_contact_id, t.id, app.account_day(ch.sub_account_id, now()),
      CASE WHEN ch.allow_notes THEN nullif(left(btrim(coalesce(p_note, '')), 280), '') END)
    ON CONFLICT (challenge_id, contact_id, task_id) DO UPDATE SET note = EXCLUDED.note;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_pts := app.points_award(ch.portal_id, p_contact_id, 'challenge_task_done', 'challenge_task', t.id, p_contact_id::text);
    SELECT count(*) INTO v_total FROM public.community_challenge_tasks WHERE challenge_id = ch.id;
    SELECT count(*) INTO v_done FROM public.community_challenge_checkins WHERE challenge_id = ch.id AND contact_id = p_contact_id;
    IF v_done >= v_total THEN
      UPDATE public.community_challenge_members SET completed_at = now()
      WHERE challenge_id = ch.id AND contact_id = p_contact_id AND completed_at IS NULL;
      GET DIAGNOSTICS v_n = ROW_COUNT;
      IF v_n > 0 THEN
        v_completed := true;
        v_pts := v_pts + app.points_award(ch.portal_id, p_contact_id, 'challenge_completed', 'challenge', ch.id, p_contact_id::text);
        PERFORM app.award_auto_badges(ch.portal_id, p_contact_id);
      END IF;
    END IF;
  ELSE
    DELETE FROM public.community_challenge_checkins WHERE challenge_id = ch.id AND contact_id = p_contact_id AND task_id = t.id;
    v_pts := -app.points_reverse('challenge_task', t.id, p_contact_id::text);
    UPDATE public.community_challenge_members SET completed_at = NULL WHERE challenge_id = ch.id AND contact_id = p_contact_id AND completed_at IS NOT NULL;
    GET DIAGNOSTICS v_n = ROW_COUNT;
    IF v_n > 0 THEN v_pts := v_pts - app.points_reverse('challenge', ch.id, p_contact_id::text); END IF;
  END IF;
  RETURN jsonb_build_object('ok', true, 'done', p_done, 'points', v_pts, 'completed', v_completed);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.challenge_today(uuid), app.student_challenge_row(uuid, uuid, uuid), app.challenge_summary(uuid, uuid),
  app.student_challenges(uuid, uuid), app.student_challenge(uuid, uuid, uuid), app.student_challenge_join(uuid, uuid, uuid, boolean),
  app.student_challenge_check(uuid, uuid, uuid, uuid, boolean, text) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.challenge_today(uuid) TO app_service;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_challenge_row(uuid, uuid, uuid), app.challenge_summary(uuid, uuid),
  app.student_challenges(uuid, uuid), app.student_challenge(uuid, uuid, uuid), app.student_challenge_join(uuid, uuid, uuid, boolean),
  app.student_challenge_check(uuid, uuid, uuid, uuid, boolean, text) TO app_service;
--> statement-breakpoint

-- ── The upgrade funnel ──────────────────────────────────────────────────────────────────────────────────────────
-- A step toward an upgrade, recorded by the portal's server (never the browser): 'locked_view', 'upgrade_view',
-- 'checkout_start'. 'purchase' is recorded by the trigger below when a payment gives a tier.
CREATE FUNCTION app.record_funnel_event(p_sub_account_id uuid, p_contact_id uuid, p_step text, p_tier_id uuid, p_ref text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_portal uuid := app.portal_or_first(p_sub_account_id); v_agency uuid;
BEGIN
  IF p_step NOT IN ('locked_view', 'upgrade_view', 'checkout_start') THEN RETURN; END IF;
  SELECT agency_id INTO v_agency FROM public.sub_accounts WHERE id = p_sub_account_id;
  IF v_agency IS NULL OR NOT EXISTS (SELECT 1 FROM public.portals p WHERE p.id = v_portal AND p.sub_account_id = p_sub_account_id) THEN RETURN; END IF;
  -- One of each step per member, tier and thing a minute (a refresh isn't a new step).
  IF p_contact_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.community_funnel_events f WHERE f.portal_id = v_portal AND f.contact_id = p_contact_id
      AND f.step = p_step AND f.tier_id IS NOT DISTINCT FROM p_tier_id AND f.ref IS NOT DISTINCT FROM left(p_ref, 200) AND f.created_at > now() - interval '1 minute') THEN
    RETURN;
  END IF;
  INSERT INTO public.community_funnel_events (agency_id, sub_account_id, portal_id, contact_id, step, tier_id, ref)
  VALUES (v_agency, p_sub_account_id, v_portal, CASE WHEN EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = p_contact_id AND c.sub_account_id = p_sub_account_id) THEN p_contact_id END,
    p_step, CASE WHEN EXISTS (SELECT 1 FROM public.community_tiers t WHERE t.id = p_tier_id AND t.portal_id = v_portal) THEN p_tier_id END, left(p_ref, 200));
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.record_funnel_event(uuid, uuid, text, uuid, text) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.record_funnel_event(uuid, uuid, text, uuid, text) TO app_service;
--> statement-breakpoint
CREATE FUNCTION app.funnel_on_tier() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.community_funnel_events (agency_id, sub_account_id, portal_id, contact_id, step, tier_id, ref)
  VALUES (NEW.agency_id, NEW.sub_account_id, NEW.portal_id, NEW.contact_id, 'purchase', NEW.tier_id, NEW.order_id::text);
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.funnel_on_tier() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER funnel_purchase AFTER INSERT ON public.community_member_tiers FOR EACH ROW
  WHEN (NEW.source IN ('payment', 'subscription')) EXECUTE FUNCTION app.funnel_on_tier();
