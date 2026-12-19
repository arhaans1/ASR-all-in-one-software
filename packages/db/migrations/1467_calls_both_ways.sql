-- Calls both ways (docs/COMM-HUB.md "Calls, callbacks and voice notes"): the agency's team calls a client's person
-- straight from the Client Hub, every finished call leaves a line in the client's # General (missed, declined, or how
-- long it lasted, with Call back), and the Calls tab lists them.

-- The team calls one of the client's people. Anyone on the agency's team who can open the client's chat may call; the
-- callee must still be an active member of the client account and not on the agency's team.
CREATE FUNCTION app.comm_call_client(p_sub_account uuid, p_callee uuid, p_offer text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_agency uuid;
  v_conv uuid;
  v_id uuid;
BEGIN
  IF v_uid IS NULL OR p_sub_account IS NULL OR p_callee IS NULL OR NOT app.can_access_sub_account(p_sub_account) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  SELECT agency_id INTO v_agency FROM public.sub_accounts WHERE id = p_sub_account AND deleted_at IS NULL;
  IF v_agency IS NULL OR NOT app.is_agency_member(v_agency) THEN RAISE EXCEPTION 'calls to clients are for the agency''s team' USING ERRCODE = '42501'; END IF;
  v_conv := app.comm_client_conversation(p_sub_account);
  IF NOT app.comm_can_read_conversation(v_conv) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF p_callee = v_uid OR NOT EXISTS (
      SELECT 1 FROM public.memberships m WHERE m.user_id = p_callee AND m.sub_account_id = p_sub_account AND m.status = 'active')
    OR EXISTS (SELECT 1 FROM public.agency_members am WHERE am.user_id = p_callee AND am.agency_id = v_agency) THEN
    RAISE EXCEPTION 'that person isn''t on this client account' USING ERRCODE = '22023';
  END IF;
  IF length(coalesce(p_offer, '')) NOT BETWEEN 1 AND 20000 THEN RAISE EXCEPTION 'the call couldn''t start' USING ERRCODE = '22023'; END IF;
  PERFORM app.comm_call_expire(v_uid);
  PERFORM app.comm_call_expire(p_callee);
  IF EXISTS (SELECT 1 FROM public.comm_calls c WHERE c.caller_user_id = v_uid AND c.created_at > now() - interval '5 seconds') THEN
    RAISE EXCEPTION 'one moment, a call is already starting' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.comm_calls c WHERE (c.callee_user_id = p_callee OR c.caller_user_id = p_callee)
      AND (c.status = 'accepted' OR (c.status = 'ringing' AND c.created_at > now() - interval '60 seconds'))) THEN
    RAISE EXCEPTION 'they''re on another call right now' USING ERRCODE = 'P0001', HINT = 'unavailable';
  END IF;
  WITH gone AS (
    UPDATE public.comm_calls c SET status = 'cancelled', ended_at = now(), ended_by = v_uid, end_reason = 'cancelled'
    WHERE c.caller_user_id = v_uid AND c.status = 'ringing' RETURNING c.id)
  DELETE FROM public.comm_call_signals s USING gone WHERE s.call_id = gone.id;
  INSERT INTO public.comm_calls (agency_id, sub_account_id, conversation_id, caller_user_id, callee_user_id, direction)
  VALUES (v_agency, p_sub_account, v_conv, v_uid, p_callee, 'to_client') RETURNING id INTO v_id;
  INSERT INTO public.comm_call_signals (call_id, agency_id, sub_account_id, offer_sdp) VALUES (v_id, v_agency, p_sub_account, p_offer);
  PERFORM app.comm_call_ping(v_id);
  RETURN v_id;
END; $$;
--> statement-breakpoint

-- A finished call leaves a line in the client's # General: who called whom, how it ended and how long it lasted. No
-- push and no unread count (both only count people's messages); the missed-call push comes from the call itself.
CREATE FUNCTION app.comm_call_line() RETURNS trigger
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_topic uuid;
BEGIN
  IF OLD.status NOT IN ('ringing', 'accepted') OR NEW.status IN ('ringing', 'accepted') THEN RETURN NEW; END IF;
  SELECT t.id INTO v_topic FROM public.comm_topics t WHERE t.conversation_id = NEW.conversation_id AND t.is_default;
  IF v_topic IS NULL THEN RETURN NEW; END IF;
  INSERT INTO public.comm_messages (conversation_id, topic_id, agency_id, sub_account_id, author_user_id, kind, body, system_event)
  VALUES (NEW.conversation_id, v_topic, NEW.agency_id, NEW.sub_account_id, NULL, 'system', '',
    jsonb_build_object('type', 'call', 'call_id', NEW.id, 'status', NEW.status, 'end_reason', NEW.end_reason, 'direction', NEW.direction,
      'caller', NEW.caller_user_id, 'caller_name', app.comm_person_name(NEW.caller_user_id),
      'callee', NEW.callee_user_id, 'callee_name', app.comm_person_name(NEW.callee_user_id),
      'duration_s', CASE WHEN NEW.answered_at IS NOT NULL
        THEN greatest(0, floor(extract(epoch FROM coalesce(NEW.ended_at, now()) - NEW.answered_at)))::int END));
  PERFORM app.comm_ping(NEW.conversation_id, v_topic);
  RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE TRIGGER comm_calls_line AFTER UPDATE OF status ON public.comm_calls FOR EACH ROW EXECUTE FUNCTION app.comm_call_line();
--> statement-breakpoint

-- Call lines are for everyone in the chat (unlike move notes, which stay the team's): the client's people read them too.
DROP POLICY comm_messages_select ON public.comm_messages;
--> statement-breakpoint
CREATE POLICY comm_messages_select ON public.comm_messages FOR SELECT TO authenticated
  USING (app.comm_can_read_conversation(conversation_id)
    AND (kind = 'user' OR system_event->>'type' = 'call' OR app.comm_is_operator(conversation_id)));
--> statement-breakpoint

-- The Calls tab: a client account's calls, newest first. The agency's team sees all of them; the client's people only
-- the calls they were on.
CREATE FUNCTION app.comm_call_log(p_sub_account uuid, p_limit int DEFAULT 50) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_agency uuid;
  v_team boolean;
BEGIN
  IF v_uid IS NULL OR p_sub_account IS NULL OR NOT app.can_access_sub_account(p_sub_account) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  SELECT agency_id INTO v_agency FROM public.sub_accounts WHERE id = p_sub_account;
  v_team := app.is_agency_member(v_agency) AND app.comm_can_read_conversation(app.comm_client_conversation(p_sub_account));
  PERFORM app.comm_call_expire(v_uid);
  RETURN coalesce((
    SELECT jsonb_agg(x ORDER BY x->>'created_at' DESC)
    FROM (
      SELECT jsonb_build_object(
        'id', c.id, 'direction', c.direction, 'status', c.status, 'end_reason', c.end_reason,
        'caller', jsonb_build_object('id', c.caller_user_id, 'name', app.comm_person_name(c.caller_user_id)),
        'callee', jsonb_build_object('id', c.callee_user_id, 'name', app.comm_person_name(c.callee_user_id)),
        'created_at', c.created_at, 'answered_at', c.answered_at, 'ended_at', c.ended_at,
        'duration_s', CASE WHEN c.answered_at IS NOT NULL AND c.ended_at IS NOT NULL
          THEN greatest(0, floor(extract(epoch FROM c.ended_at - c.answered_at)))::int END) AS x
      FROM public.comm_calls c
      WHERE c.sub_account_id = p_sub_account AND (v_team OR c.caller_user_id = v_uid OR c.callee_user_id = v_uid)
      ORDER BY c.created_at DESC
      LIMIT least(greatest(coalesce(p_limit, 50), 1), 200)
    ) s), '[]'::jsonb);
END; $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.comm_call_client(uuid, uuid, text), app.comm_call_log(uuid, int), app.comm_call_line() FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.comm_call_client(uuid, uuid, text), app.comm_call_log(uuid, int) TO authenticated;

--> statement-breakpoint

-- A call the team starts (no callback request behind it) says "<name> is calling" on the client's phone; "is calling you
-- back" stays for calls that answer a callback request. Same functions as before otherwise (grants unchanged).
CREATE OR REPLACE FUNCTION app.comm_call_alert_claim(p_kind text, p_id uuid) RETURNS TABLE (user_id uuid, title text, body text, link text, tag text, subs jsonb)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  r record;
  v_dur text;
BEGIN
  IF p_kind = 'call' THEN
    UPDATE public.comm_calls c SET alerted_at = now()
    WHERE c.id = p_id AND c.alerted_at IS NULL AND c.status = 'ringing' AND c.created_at > now() - interval '60 seconds'
    RETURNING c.* INTO r;
    IF r.id IS NULL THEN RETURN; END IF;
    RETURN QUERY SELECT r.callee_user_id,
      left(CASE WHEN r.direction = 'to_agency' THEN coalesce((SELECT s.name FROM public.sub_accounts s WHERE s.id = r.sub_account_id), 'A client') || ' is calling'
        ELSE app.comm_person_name(r.caller_user_id) || CASE WHEN r.callback_id IS NULL THEN ' is calling' ELSE ' is calling you back' END END, 200),
      left(CASE WHEN r.direction = 'to_agency' THEN app.comm_person_name(r.caller_user_id) || ' · Tap to answer' ELSE 'Tap to answer' END, 300),
      CASE WHEN r.direction = 'to_agency' THEN '/agency/' || r.agency_id || '/chat?c=' || r.sub_account_id || '&call=' || r.id
        ELSE '/s/' || r.sub_account_id || '/team-chat?call=' || r.id END,
      'call-' || r.id,
      (SELECT jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth)) FROM public.push_subscriptions s WHERE s.user_id = r.callee_user_id)
    WHERE EXISTS (SELECT 1 FROM public.push_subscriptions s WHERE s.user_id = r.callee_user_id);
  ELSIF p_kind = 'callback' THEN
    UPDATE public.comm_callbacks cb SET alerted_at = now()
    WHERE cb.id = p_id AND cb.alerted_at IS NULL AND cb.assignee_user_id IS NOT NULL AND cb.created_at > now() - interval '10 minutes'
    RETURNING cb.* INTO r;
    IF r.id IS NULL THEN RETURN; END IF;
    RETURN QUERY SELECT r.assignee_user_id,
      left(coalesce((SELECT s.name FROM public.sub_accounts s WHERE s.id = r.sub_account_id), 'A client') || ' asked for a callback', 200),
      left(app.comm_person_name(r.requested_by) || ': ' || (SELECT m.body FROM public.comm_messages m WHERE m.id = r.message_id), 300),
      '/agency/' || r.agency_id || '/chat?c=' || r.sub_account_id || '&topic=' || (SELECT m.topic_id FROM public.comm_messages m WHERE m.id = r.message_id),
      'comm-' || r.conversation_id,
      (SELECT jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth)) FROM public.push_subscriptions s WHERE s.user_id = r.assignee_user_id)
    WHERE EXISTS (SELECT 1 FROM public.push_subscriptions s WHERE s.user_id = r.assignee_user_id);
  ELSIF p_kind = 'voice_note' THEN
    UPDATE public.comm_voice_notes v SET alerted_at = now()
    WHERE v.id = p_id AND v.alerted_at IS NULL AND v.for_user_id IS NOT NULL AND v.created_at > now() - interval '10 minutes'
    RETURNING v.* INTO r;
    IF r.id IS NULL THEN RETURN; END IF;
    v_dur := (r.duration_ms / 60000)::text || ':' || lpad(((r.duration_ms / 1000) % 60)::text, 2, '0');
    RETURN QUERY SELECT r.for_user_id,
      left(coalesce((SELECT s.name FROM public.sub_accounts s WHERE s.id = r.sub_account_id), 'A client') || ' sent a voice note', 200),
      left(app.comm_person_name(r.created_by) || ' · ' || v_dur, 300),
      '/agency/' || r.agency_id || '/chat?c=' || r.sub_account_id || '&topic=' || (SELECT m.topic_id FROM public.comm_messages m WHERE m.id = r.message_id),
      'comm-' || r.conversation_id,
      (SELECT jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth)) FROM public.push_subscriptions s WHERE s.user_id = r.for_user_id)
    WHERE EXISTS (SELECT 1 FROM public.push_subscriptions s WHERE s.user_id = r.for_user_id);
  END IF;
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.comm_call_ring_state(p_id uuid)
RETURNS TABLE (status text, end_reason text, age_ms int, user_id uuid, title text, body text, link text, tag text,
  missed_title text, missed_body text, missed_link text, subs jsonb)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  r record;
  v_client text;
  v_caller text;
BEGIN
  -- Only calls whose push went out (app.comm_call_alert_claim), and only for 2 minutes.
  SELECT c.* INTO r FROM public.comm_calls c WHERE c.id = p_id AND c.alerted_at IS NOT NULL AND c.created_at > now() - interval '2 minutes';
  IF r.id IS NULL THEN RETURN; END IF;
  PERFORM app.comm_call_expire(r.callee_user_id);
  SELECT c.status, c.end_reason INTO r.status, r.end_reason FROM public.comm_calls c WHERE c.id = p_id;
  v_client := coalesce((SELECT s.name FROM public.sub_accounts s WHERE s.id = r.sub_account_id), 'A client');
  v_caller := app.comm_person_name(r.caller_user_id);
  RETURN QUERY SELECT r.status, r.end_reason, (extract(epoch FROM now() - r.created_at) * 1000)::int, r.callee_user_id,
    left(CASE WHEN r.direction = 'to_agency' THEN v_client || ' is calling' ELSE v_caller || CASE WHEN r.callback_id IS NULL THEN ' is calling' ELSE ' is calling you back' END END, 200),
    left(CASE WHEN r.direction = 'to_agency' THEN v_caller || ' · Tap to answer' ELSE 'Tap to answer' END, 300),
    CASE WHEN r.direction = 'to_agency' THEN '/agency/' || r.agency_id || '/chat?c=' || r.sub_account_id || '&call=' || r.id
      ELSE '/s/' || r.sub_account_id || '/team-chat?call=' || r.id END,
    'call-' || r.id,
    left('Missed call from ' || CASE WHEN r.direction = 'to_agency' THEN v_client ELSE v_caller END, 200),
    left(CASE WHEN r.direction = 'to_agency' THEN v_caller || ' called · Tap to open the chat' ELSE 'Tap to open the chat' END, 300),
    CASE WHEN r.direction = 'to_agency' THEN '/agency/' || r.agency_id || '/chat?c=' || r.sub_account_id
      ELSE '/s/' || r.sub_account_id || '/team-chat' END,
    (SELECT jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth)) FROM public.push_subscriptions s WHERE s.user_id = r.callee_user_id)
  WHERE EXISTS (SELECT 1 FROM public.push_subscriptions s WHERE s.user_id = r.callee_user_id);
END; $$;
