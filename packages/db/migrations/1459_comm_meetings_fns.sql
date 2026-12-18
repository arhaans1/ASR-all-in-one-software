-- Communication Hub Phase B (docs/COMM-HUB.md "Meetings"): a meeting scheduled in a chat by the agency's team, posted
-- as a message in the topic with its card under it. Everyone in the chat reads it (RLS); it is made only through
-- app.comm_create_meeting (the team, as themselves). The server then makes the event in the organiser's own connected
-- calendar (Google Meet link, invites sent by Google) with the app_service functions below, and records the result.

CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.comm_meetings FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.comm_meetings FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.comm_meetings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY comm_meetings_select ON public.comm_meetings FOR SELECT TO authenticated USING (app.comm_can_read_conversation(conversation_id));
--> statement-breakpoint
REVOKE ALL ON public.comm_meetings FROM anon;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.comm_meetings FROM authenticated;
--> statement-breakpoint
CREATE FUNCTION app.comm_on_meeting() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM app.comm_ping(NEW.conversation_id, NEW.topic_id);
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER comm_meeting_changed AFTER INSERT OR UPDATE ON public.comm_meetings FOR EACH ROW EXECUTE FUNCTION app.comm_on_meeting();
--> statement-breakpoint

-- Schedules a meeting in a topic (the agency's team only): guests must be people in the chat, on their side. Posts the
-- meeting as the caller's message (the guests are mentioned, so they're notified even when they muted the chat) and
-- returns the meeting's id. The invites come next, from the server.
CREATE FUNCTION app.comm_create_meeting(p_topic uuid, p_title text, p_starts_at timestamptz, p_minutes int, p_agency_guests uuid[],
  p_client_guests uuid[], p_want_meet boolean, p_notes text, p_time_zone text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  t record;
  v_title text := app.comm_clean_name(p_title, 200);
  v_tz text := coalesce(nullif(btrim(p_time_zone), ''), 'Asia/Kolkata');
  v_agency uuid[];
  v_client uuid[];
  v_message uuid;
  v_id uuid;
BEGIN
  SELECT tp.id, tp.conversation_id, tp.archived_at, c.kind, c.agency_id, c.sub_account_id INTO t
  FROM public.comm_topics tp JOIN public.comm_conversations c ON c.id = tp.conversation_id WHERE tp.id = p_topic;
  IF NOT FOUND OR v_uid IS NULL OR NOT app.comm_can_post(t.conversation_id) OR NOT app.comm_is_operator(t.conversation_id) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF t.archived_at IS NOT NULL THEN RAISE EXCEPTION 'this topic is archived' USING ERRCODE = '22023'; END IF;
  IF v_title IS NULL OR v_title = '' THEN RAISE EXCEPTION 'give the meeting a title' USING ERRCODE = '22023'; END IF;
  IF p_starts_at IS NULL OR p_starts_at < now() - interval '1 hour' THEN RAISE EXCEPTION 'pick a time that hasn''t passed' USING ERRCODE = '22023'; END IF;
  IF p_minutes IS NULL OR p_minutes < 5 OR p_minutes > 720 THEN RAISE EXCEPTION 'meetings are 5 minutes to 12 hours' USING ERRCODE = '22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names z WHERE z.name = v_tz) THEN RAISE EXCEPTION 'unknown time zone' USING ERRCODE = '22023'; END IF;
  IF length(coalesce(p_notes, '')) > 2000 THEN RAISE EXCEPTION 'notes can be up to 2000 characters' USING ERRCODE = '22023'; END IF;

  SELECT coalesce(array_agg(DISTINCT g), '{}') INTO v_agency FROM unnest(coalesce(p_agency_guests, '{}')) g;
  SELECT coalesce(array_agg(DISTINCT g), '{}') INTO v_client FROM unnest(coalesce(p_client_guests, '{}')) g;
  IF t.kind <> 'client' AND cardinality(v_client) > 0 THEN RAISE EXCEPTION 'client guests are for client chats' USING ERRCODE = '22023'; END IF;
  IF cardinality(v_agency) + cardinality(v_client) = 0 THEN RAISE EXCEPTION 'invite at least one person' USING ERRCODE = '22023'; END IF;
  IF cardinality(v_agency) + cardinality(v_client) > 50 THEN RAISE EXCEPTION 'up to 50 guests' USING ERRCODE = '22023'; END IF;
  IF EXISTS (SELECT 1 FROM unnest(v_agency) g WHERE g NOT IN (SELECT p.user_id FROM app.comm_participant_ids(t.conversation_id) p WHERE p.side = 'agency'))
    OR EXISTS (SELECT 1 FROM unnest(v_client) g WHERE g NOT IN (SELECT p.user_id FROM app.comm_participant_ids(t.conversation_id) p WHERE p.side = 'client')) THEN
    RAISE EXCEPTION 'guests must be people in this chat' USING ERRCODE = '22023';
  END IF;

  v_message := app.comm_post_message(p_topic,
    '📅 ' || v_title || ' · ' || to_char(p_starts_at AT TIME ZONE v_tz, 'Dy DD Mon YYYY, FMHH12:MI AM') || ' (' || v_tz || ')',
    NULL, false, v_agency || v_client, '[]'::jsonb);
  INSERT INTO public.comm_meetings (conversation_id, topic_id, agency_id, sub_account_id, message_id, title, notes, starts_at, ends_at, time_zone,
    agency_guest_ids, client_guest_ids, want_meet, created_by)
  VALUES (t.conversation_id, p_topic, t.agency_id, t.sub_account_id, v_message, v_title, btrim(coalesce(p_notes, '')), p_starts_at,
    p_starts_at + make_interval(mins => p_minutes), v_tz, v_agency, v_client, coalesce(p_want_meet, true), v_uid)
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint

-- Server side (app_service): the meeting's details and guests' addresses for the organiser's calendar invite, while
-- it is still waiting for one; and the result (the event, its Meet link, or why there's none).
CREATE FUNCTION app.comm_meeting_invite(p_meeting uuid) RETURNS TABLE (id uuid, organizer_id uuid, title text, notes text, starts_at timestamptz,
  ends_at timestamptz, time_zone text, want_meet boolean, chat_name text, guests jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT x.id, x.created_by, x.title, x.notes, x.starts_at, x.ends_at, x.time_zone, x.want_meet,
    coalesce(s.name, c.name, 'Team chat'),
    coalesce((SELECT jsonb_agg(jsonb_build_object('user_id', p.id, 'email', p.email, 'name', app.comm_person_name(p.id)) ORDER BY p.email)
      FROM public.profiles p WHERE p.id = ANY (x.agency_guest_ids || x.client_guest_ids) AND p.id IS DISTINCT FROM x.created_by
        AND p.email IS NOT NULL AND p.email <> ''), '[]'::jsonb)
  FROM public.comm_meetings x
  JOIN public.comm_conversations c ON c.id = x.conversation_id
  LEFT JOIN public.sub_accounts s ON s.id = x.sub_account_id
  WHERE x.id = p_meeting AND x.invite_status = 'pending';
$$;
--> statement-breakpoint
CREATE FUNCTION app.comm_meeting_invite_result(p_meeting uuid, p_status text, p_event_id text, p_meet_url text, p_link text, p_error text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_status NOT IN ('sent', 'no_calendar', 'failed') THEN RAISE EXCEPTION 'bad status' USING ERRCODE = '22023'; END IF;
  UPDATE public.comm_meetings SET invite_status = p_status, calendar_event_id = left(p_event_id, 300),
    meet_url = CASE WHEN p_meet_url LIKE 'https://%' THEN left(p_meet_url, 500) END,
    calendar_link = CASE WHEN p_link LIKE 'https://%' THEN left(p_link, 1000) END,
    invite_error = left(p_error, 300)
  WHERE id = p_meeting AND invite_status = 'pending';
END; $$;
--> statement-breakpoint

-- ── Grants ───────────────────────────────────────────────────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION app.comm_on_meeting(), app.comm_create_meeting(uuid, text, timestamptz, int, uuid[], uuid[], boolean, text, text),
  app.comm_meeting_invite(uuid), app.comm_meeting_invite_result(uuid, text, text, text, text, text)
FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.comm_create_meeting(uuid, text, timestamptz, int, uuid[], uuid[], boolean, text, text) TO authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.comm_meeting_invite(uuid), app.comm_meeting_invite_result(uuid, text, text, text, text, text) TO app_service;
