-- Communication Hub Phase C (docs/COMM-HUB.md "Calls, callbacks and voice notes"): row-level security, triggers and
-- the app.comm_call_* functions. Reads go through RLS; every write goes through a SECURITY DEFINER function that checks
-- the caller first. Realtime pings carry only ids (like app.comm_ping); the browser then reads as the person.
-- No phone numbers anywhere: calls are browser to browser (WebRTC), signalled through app.comm_call_signals.

-- ── Helpers ──────────────────────────────────────────────────────────────────────────────────────────────────────
-- Inside office hours: the day and time on the person's own clock (an unknown time zone counts as India's).
CREATE FUNCTION app.comm_call_in_hours(p_days text[], p_from text, p_to text, p_timezone text, p_at timestamptz DEFAULT now()) RETURNS boolean
LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE v_local timestamp;
BEGIN
  BEGIN
    v_local := p_at AT TIME ZONE p_timezone;
  EXCEPTION WHEN OTHERS THEN
    v_local := p_at AT TIME ZONE 'Asia/Kolkata';
  END;
  RETURN (ARRAY['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'])[extract(dow FROM v_local)::int + 1] = ANY (coalesce(p_days, '{}'))
    AND to_char(v_local, 'HH24:MI') >= p_from AND to_char(v_local, 'HH24:MI') < p_to;
END; $$;
--> statement-breakpoint
-- A client account's Account Manager: the operator of its latest project that isn't archived, while they're still an
-- active agency-wide member (the Client Hub's "My clients" uses the same projects).
CREATE FUNCTION app.comm_account_manager(p_sub_account uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT pr.operator_id
  FROM public.projects pr
  JOIN public.sub_accounts s ON s.id = pr.sub_account_id
  JOIN public.memberships m ON m.user_id = pr.operator_id AND m.agency_id = s.agency_id AND m.sub_account_id IS NULL AND m.status = 'active'
  WHERE pr.sub_account_id = p_sub_account AND pr.status <> 'archived' AND pr.operator_id IS NOT NULL
  ORDER BY pr.updated_at DESC, pr.created_at DESC
  LIMIT 1;
$$;
--> statement-breakpoint
-- Calls nobody picked up within a minute count as missed; calls left open for 4 hours (a closed tab) as ended.
CREATE FUNCTION app.comm_call_expire(p_user uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  WITH gone AS (
    UPDATE public.comm_calls c SET status = 'missed', ended_at = now()
    WHERE c.status = 'ringing' AND c.created_at < now() - interval '60 seconds' AND (c.callee_user_id = p_user OR c.caller_user_id = p_user)
    RETURNING c.id)
  DELETE FROM public.comm_call_signals s USING gone WHERE s.call_id = gone.id;
  WITH gone AS (
    UPDATE public.comm_calls c SET status = 'ended', ended_at = now()
    WHERE c.status = 'accepted' AND c.answered_at < now() - interval '4 hours' AND (c.callee_user_id = p_user OR c.caller_user_id = p_user)
    RETURNING c.id)
  DELETE FROM public.comm_call_signals s USING gone WHERE s.call_id = gone.id;
END; $$;
--> statement-breakpoint
-- Whether a teammate can take a client call now: 'disabled', 'online', 'busy' (set Busy, or on another call),
-- 'offline' (set Offline) or 'after_hours'.
CREATE FUNCTION app.comm_call_state(p_agency uuid, p_user uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE
    WHEN s.user_id IS NULL OR NOT s.enabled THEN 'disabled'
    WHEN s.status = 'offline' THEN 'offline'
    WHEN s.status = 'busy' THEN 'busy'
    WHEN NOT app.comm_call_in_hours(s.days, s.from_time, s.to_time, s.timezone) THEN 'after_hours'
    WHEN EXISTS (
      SELECT 1 FROM public.comm_calls c
      WHERE (c.callee_user_id = p_user OR c.caller_user_id = p_user)
        AND ((c.status = 'accepted' AND c.answered_at > now() - interval '4 hours') OR (c.status = 'ringing' AND c.created_at > now() - interval '60 seconds'))) THEN 'busy'
    ELSE 'online' END
  FROM (SELECT p_user AS uid) u
  LEFT JOIN public.comm_call_settings s ON s.agency_id = p_agency AND s.user_id = u.uid;
$$;
--> statement-breakpoint
-- "<user> changed" to the people on a call (ids only); their browsers then read the call as themselves.
CREATE FUNCTION app.comm_call_ping(p_call uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE c record;
BEGIN
  IF to_regprocedure('realtime.send(jsonb, text, text, boolean)') IS NULL THEN RETURN; END IF;
  SELECT caller_user_id, callee_user_id INTO c FROM public.comm_calls WHERE id = p_call;
  IF NOT FOUND THEN RETURN; END IF;
  BEGIN
    EXECUTE 'SELECT realtime.send($1, $2, $3, false)'
      USING jsonb_build_object('call_id', p_call, 'at', now()), 'call', 'comm-call-' || c.caller_user_id::text;
    EXECUTE 'SELECT realtime.send($1, $2, $3, false)'
      USING jsonb_build_object('call_id', p_call, 'at', now()), 'call', 'comm-call-' || c.callee_user_id::text;
  EXCEPTION WHEN OTHERS THEN
    NULL;
  END;
END; $$;
--> statement-breakpoint

-- ── Row-level security ───────────────────────────────────────────────────────────────────────────────────────────
-- Calling settings: the agency's own members (no phone numbers are kept). Calls and their signals: the two people on
-- the call. Callbacks and voice notes: whoever can read the client's chat.
ALTER TABLE public.comm_call_settings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY comm_call_settings_select ON public.comm_call_settings FOR SELECT TO authenticated USING (app.is_agency_member(agency_id));
--> statement-breakpoint
ALTER TABLE public.comm_calls ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY comm_calls_select ON public.comm_calls FOR SELECT TO authenticated
  USING (caller_user_id = (SELECT auth.uid()) OR callee_user_id = (SELECT auth.uid()));
--> statement-breakpoint
ALTER TABLE public.comm_call_signals ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY comm_call_signals_select ON public.comm_call_signals FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.comm_calls c WHERE c.id = call_id AND (c.caller_user_id = (SELECT auth.uid()) OR c.callee_user_id = (SELECT auth.uid()))));
--> statement-breakpoint
ALTER TABLE public.comm_callbacks ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY comm_callbacks_select ON public.comm_callbacks FOR SELECT TO authenticated USING (app.comm_can_read_conversation(conversation_id));
--> statement-breakpoint
ALTER TABLE public.comm_voice_notes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY comm_voice_notes_select ON public.comm_voice_notes FOR SELECT TO authenticated USING (app.comm_can_read_conversation(conversation_id));
--> statement-breakpoint
-- No direct writes: every change goes through the functions below. Signed-out visitors get nothing.
REVOKE ALL ON public.comm_call_settings, public.comm_calls, public.comm_call_signals, public.comm_callbacks, public.comm_voice_notes FROM anon, public;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.comm_call_settings, public.comm_calls, public.comm_call_signals, public.comm_callbacks, public.comm_voice_notes FROM authenticated;
--> statement-breakpoint

-- ── Audit and timestamps ─────────────────────────────────────────────────────────────────────────────────────────
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.comm_call_settings FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.comm_calls FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.comm_call_signals FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.comm_callbacks FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
-- Settings changes and callbacks are logged in full; calls when they start, are answered or end (the session
-- descriptions, which hold network addresses, live in comm_call_signals, which isn't logged and is cleared at the end).
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.comm_call_settings FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OF status OR DELETE ON public.comm_calls FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.comm_callbacks FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR DELETE ON public.comm_voice_notes FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint

-- ── Settings ─────────────────────────────────────────────────────────────────────────────────────────────────────
-- "Enable client voice calls" and office hours: the person themselves, or whoever manages the agency's team.
CREATE FUNCTION app.comm_call_save_settings(p_agency uuid, p_user uuid, p_enabled boolean, p_days text[], p_from text, p_to text, p_timezone text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_days text[];
  v_tz text := coalesce(nullif(btrim(p_timezone), ''), 'Asia/Kolkata');
BEGIN
  IF v_uid IS NULL OR NOT app.is_agency_member(p_agency)
    OR (p_user IS DISTINCT FROM v_uid AND NOT app.is_agency_owner(p_agency) AND NOT app.can_agency(p_agency, 'team.manage')) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.memberships m WHERE m.agency_id = p_agency AND m.user_id = p_user AND m.sub_account_id IS NULL AND m.status = 'active') THEN
    RAISE EXCEPTION 'they aren''t on the agency''s team' USING ERRCODE = '22023';
  END IF;
  SELECT coalesce(array_agg(DISTINCT d ORDER BY d), '{}') INTO v_days FROM unnest(coalesce(p_days, '{}')) d;
  IF cardinality(v_days) = 0 OR NOT v_days <@ ARRAY['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] THEN
    RAISE EXCEPTION 'pick the days you take calls' USING ERRCODE = '22023';
  END IF;
  IF coalesce(p_from, '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' OR coalesce(p_to, '') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' OR p_from >= p_to THEN
    RAISE EXCEPTION 'office hours must end after they start' USING ERRCODE = '22023';
  END IF;
  BEGIN
    PERFORM now() AT TIME ZONE v_tz;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'pick a time zone' USING ERRCODE = '22023';
  END;
  INSERT INTO public.comm_call_settings (agency_id, user_id, enabled, days, from_time, to_time, timezone)
  VALUES (p_agency, p_user, coalesce(p_enabled, false), v_days, p_from, p_to, v_tz)
  ON CONFLICT (agency_id, user_id) DO UPDATE SET enabled = EXCLUDED.enabled, days = EXCLUDED.days, from_time = EXCLUDED.from_time,
    to_time = EXCLUDED.to_time, timezone = EXCLUDED.timezone;
END; $$;
--> statement-breakpoint
-- Online, Busy or Offline: only the person themselves.
CREATE FUNCTION app.comm_call_set_status(p_agency uuid, p_status text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL OR NOT app.is_agency_member(p_agency) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF p_status IS NULL OR p_status NOT IN ('online', 'busy', 'offline') THEN RAISE EXCEPTION 'pick Online, Busy or Offline' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.comm_call_settings (agency_id, user_id, status, status_changed_at) VALUES (p_agency, v_uid, p_status, now())
  ON CONFLICT (agency_id, user_id) DO UPDATE SET status = EXCLUDED.status, status_changed_at = now()
  WHERE public.comm_call_settings.status IS DISTINCT FROM EXCLUDED.status;
END; $$;
--> statement-breakpoint
-- What a client account's people see next to "Call Account Manager": null when they can't read its chat; otherwise
-- whether calling is on, the manager's name and state, and their office hours. Never a phone number.
CREATE FUNCTION app.comm_call_availability(p_sub_account uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_agency uuid;
  v_am uuid;
  v_state text;
  s record;
BEGIN
  IF v_uid IS NULL OR p_sub_account IS NULL OR NOT app.can_access_sub_account(p_sub_account) THEN RETURN NULL; END IF;
  SELECT agency_id INTO v_agency FROM public.sub_accounts WHERE id = p_sub_account;
  v_am := app.comm_account_manager(p_sub_account);
  IF v_am IS NULL THEN
    RETURN jsonb_build_object('enabled', false, 'manager', NULL, 'state', 'disabled', 'can_call', false);
  END IF;
  PERFORM app.comm_call_expire(v_am);
  v_state := app.comm_call_state(v_agency, v_am);
  SELECT days, from_time, to_time, timezone INTO s FROM public.comm_call_settings WHERE agency_id = v_agency AND user_id = v_am;
  RETURN jsonb_build_object(
    'enabled', v_state <> 'disabled',
    'manager', jsonb_build_object('id', v_am, 'name', app.comm_person_name(v_am)),
    'state', v_state,
    -- Calls are for the client's people (the agency's own team sees the client's view, but doesn't call itself).
    'can_call', v_state <> 'disabled' AND v_am <> v_uid AND NOT app.is_agency_member(v_agency),
    'hours', CASE WHEN s.days IS NULL THEN NULL ELSE jsonb_build_object('days', to_jsonb(s.days), 'from', s.from_time, 'to', s.to_time, 'timezone', s.timezone) END);
END; $$;
--> statement-breakpoint

-- ── Calls ────────────────────────────────────────────────────────────────────────────────────────────────────────
-- A client calls their Account Manager (who must be Online, in office hours and free). p_offer is the caller's
-- WebRTC offer with its ICE candidates.
CREATE FUNCTION app.comm_call_start(p_sub_account uuid, p_offer text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_agency uuid;
  v_am uuid;
  v_conv uuid;
  v_id uuid;
BEGIN
  IF v_uid IS NULL OR p_sub_account IS NULL OR NOT app.can_access_sub_account(p_sub_account) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  SELECT agency_id INTO v_agency FROM public.sub_accounts WHERE id = p_sub_account;
  IF app.is_agency_member(v_agency) THEN RAISE EXCEPTION 'calls are for the client''s people' USING ERRCODE = '42501'; END IF;
  IF length(coalesce(p_offer, '')) NOT BETWEEN 1 AND 20000 THEN RAISE EXCEPTION 'the call couldn''t start' USING ERRCODE = '22023'; END IF;
  v_am := app.comm_account_manager(p_sub_account);
  IF v_am IS NULL THEN RAISE EXCEPTION 'there''s no Account Manager to call yet' USING ERRCODE = '22023'; END IF;
  PERFORM app.comm_call_expire(v_am);
  PERFORM app.comm_call_expire(v_uid);
  IF EXISTS (SELECT 1 FROM public.comm_calls c WHERE c.caller_user_id = v_uid AND c.created_at > now() - interval '5 seconds') THEN
    RAISE EXCEPTION 'one moment, a call is already starting' USING ERRCODE = '22023';
  END IF;
  -- Your own earlier call that's still ringing stops (so it doesn't count as the manager being busy).
  WITH gone AS (
    UPDATE public.comm_calls c SET status = 'cancelled', ended_at = now(), ended_by = v_uid
    WHERE c.caller_user_id = v_uid AND c.status = 'ringing' RETURNING c.id)
  DELETE FROM public.comm_call_signals s USING gone WHERE s.call_id = gone.id;
  IF app.comm_call_state(v_agency, v_am) <> 'online' THEN
    RAISE EXCEPTION 'your Account Manager isn''t available right now' USING ERRCODE = 'P0001', HINT = 'unavailable';
  END IF;
  v_conv := app.comm_client_conversation(p_sub_account);
  INSERT INTO public.comm_calls (agency_id, sub_account_id, conversation_id, caller_user_id, callee_user_id, direction)
  VALUES (v_agency, p_sub_account, v_conv, v_uid, v_am, 'to_agency') RETURNING id INTO v_id;
  INSERT INTO public.comm_call_signals (call_id, agency_id, sub_account_id, offer_sdp) VALUES (v_id, v_agency, p_sub_account, p_offer);
  PERFORM app.comm_call_ping(v_id);
  RETURN v_id;
END; $$;
--> statement-breakpoint
-- The team calls a client back from a callback card ("Call back now"): rings the person who asked.
CREATE FUNCTION app.comm_call_back(p_callback uuid, p_offer text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  cb record;
  v_id uuid;
BEGIN
  SELECT * INTO cb FROM public.comm_callbacks WHERE id = p_callback;
  IF NOT FOUND OR v_uid IS NULL OR NOT app.comm_is_operator(cb.conversation_id) OR NOT app.comm_can_read_conversation(cb.conversation_id) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF cb.status IN ('done', 'cancelled') THEN RAISE EXCEPTION 'this callback is closed' USING ERRCODE = '22023'; END IF;
  IF cb.requested_by IS NULL OR cb.requested_by = v_uid OR NOT EXISTS (
    SELECT 1 FROM public.memberships m WHERE m.user_id = cb.requested_by AND m.sub_account_id = cb.sub_account_id AND m.status = 'active') THEN
    RAISE EXCEPTION 'the person who asked is no longer on this account' USING ERRCODE = '22023';
  END IF;
  IF length(coalesce(p_offer, '')) NOT BETWEEN 1 AND 20000 THEN RAISE EXCEPTION 'the call couldn''t start' USING ERRCODE = '22023'; END IF;
  PERFORM app.comm_call_expire(v_uid);
  PERFORM app.comm_call_expire(cb.requested_by);
  IF EXISTS (SELECT 1 FROM public.comm_calls c WHERE c.caller_user_id = v_uid AND c.created_at > now() - interval '5 seconds') THEN
    RAISE EXCEPTION 'one moment, a call is already starting' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM public.comm_calls c WHERE (c.callee_user_id = cb.requested_by OR c.caller_user_id = cb.requested_by)
      AND (c.status = 'accepted' OR (c.status = 'ringing' AND c.created_at > now() - interval '60 seconds'))) THEN
    RAISE EXCEPTION 'they''re on another call right now' USING ERRCODE = 'P0001', HINT = 'unavailable';
  END IF;
  WITH gone AS (
    UPDATE public.comm_calls c SET status = 'cancelled', ended_at = now(), ended_by = v_uid
    WHERE c.caller_user_id = v_uid AND c.status = 'ringing' RETURNING c.id)
  DELETE FROM public.comm_call_signals s USING gone WHERE s.call_id = gone.id;
  INSERT INTO public.comm_calls (agency_id, sub_account_id, conversation_id, caller_user_id, callee_user_id, direction, callback_id)
  VALUES (cb.agency_id, cb.sub_account_id, cb.conversation_id, v_uid, cb.requested_by, 'to_client', cb.id) RETURNING id INTO v_id;
  INSERT INTO public.comm_call_signals (call_id, agency_id, sub_account_id, offer_sdp) VALUES (v_id, cb.agency_id, cb.sub_account_id, p_offer);
  PERFORM app.comm_call_ping(v_id);
  RETURN v_id;
END; $$;
--> statement-breakpoint
-- A call as one of its two people sees it (with the other side's session description), or null.
CREATE FUNCTION app.comm_call_get(p_call uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  c record;
BEGIN
  IF v_uid IS NULL THEN RETURN NULL; END IF;
  PERFORM app.comm_call_expire(v_uid);
  SELECT x.*, sg.offer_sdp, sg.answer_sdp, s.name AS client_name INTO c
  FROM public.comm_calls x
  JOIN public.sub_accounts s ON s.id = x.sub_account_id
  LEFT JOIN public.comm_call_signals sg ON sg.call_id = x.id
  WHERE x.id = p_call AND (x.caller_user_id = v_uid OR x.callee_user_id = v_uid);
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN jsonb_build_object(
    'id', c.id, 'agency_id', c.agency_id, 'sub_account_id', c.sub_account_id, 'conversation_id', c.conversation_id,
    'direction', c.direction, 'status', c.status, 'role', CASE WHEN c.caller_user_id = v_uid THEN 'caller' ELSE 'callee' END,
    'caller', jsonb_build_object('id', c.caller_user_id, 'name', app.comm_person_name(c.caller_user_id)),
    'callee', jsonb_build_object('id', c.callee_user_id, 'name', app.comm_person_name(c.callee_user_id)),
    'client_name', c.client_name, 'callback_id', c.callback_id,
    'created_at', c.created_at, 'answered_at', c.answered_at, 'ended_at', c.ended_at,
    -- Each side reads only the other's description: the callee the offer, the caller the answer.
    'offer', CASE WHEN c.callee_user_id = v_uid AND c.status = 'ringing' THEN c.offer_sdp END,
    'answer', CASE WHEN c.caller_user_id = v_uid AND c.status = 'accepted' THEN c.answer_sdp END);
END; $$;
--> statement-breakpoint
-- Calls ringing for the signed-in person right now (newest first), for the ringing overlay.
CREATE FUNCTION app.comm_call_incoming() RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RETURN '[]'::jsonb; END IF;
  PERFORM app.comm_call_expire(v_uid);
  RETURN coalesce((
    SELECT jsonb_agg(app.comm_call_get(c.id) ORDER BY c.created_at DESC)
    FROM public.comm_calls c WHERE c.callee_user_id = v_uid AND c.status = 'ringing' AND c.created_at > now() - interval '60 seconds'), '[]'::jsonb);
END; $$;
--> statement-breakpoint
-- The callee picks up with their answer. A callback's card turns "Done".
CREATE FUNCTION app.comm_call_answer(p_call uuid, p_answer text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  c record;
BEGIN
  IF length(coalesce(p_answer, '')) NOT BETWEEN 1 AND 20000 THEN RAISE EXCEPTION 'the call couldn''t connect' USING ERRCODE = '22023'; END IF;
  SELECT * INTO c FROM public.comm_calls WHERE id = p_call AND callee_user_id = v_uid FOR UPDATE;
  IF NOT FOUND OR v_uid IS NULL THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF c.status <> 'ringing' OR c.created_at < now() - interval '60 seconds' THEN RAISE EXCEPTION 'this call has ended' USING ERRCODE = '22023'; END IF;
  UPDATE public.comm_calls SET status = 'accepted', answered_at = now() WHERE id = p_call;
  UPDATE public.comm_call_signals SET answer_sdp = p_answer WHERE call_id = p_call;
  IF c.callback_id IS NOT NULL THEN
    UPDATE public.comm_callbacks SET status = 'done', done_at = now(), done_by = c.caller_user_id WHERE id = c.callback_id AND status IN ('pending', 'scheduled');
    PERFORM app.comm_ping(c.conversation_id, NULL);
  END IF;
  PERFORM app.comm_call_ping(p_call);
END; $$;
--> statement-breakpoint
-- Declining, hanging up, or a call nobody answered (p_reason 'missed', from the caller after the ring timed out;
-- 'failed' when the connection dropped). Either person on the call.
CREATE FUNCTION app.comm_call_end(p_call uuid, p_reason text DEFAULT NULL) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  c record;
  v_status text;
BEGIN
  SELECT * INTO c FROM public.comm_calls WHERE id = p_call AND (caller_user_id = v_uid OR callee_user_id = v_uid) FOR UPDATE;
  IF NOT FOUND OR v_uid IS NULL THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF c.status NOT IN ('ringing', 'accepted') THEN RETURN c.status; END IF;
  v_status := CASE
    WHEN c.status = 'accepted' THEN CASE WHEN p_reason = 'failed' THEN 'failed' ELSE 'ended' END
    WHEN c.callee_user_id = v_uid THEN 'declined'
    WHEN p_reason = 'missed' THEN 'missed'
    WHEN p_reason = 'failed' THEN 'failed'
    ELSE 'cancelled' END;
  UPDATE public.comm_calls SET status = v_status, ended_at = now(), ended_by = v_uid WHERE id = p_call;
  DELETE FROM public.comm_call_signals WHERE call_id = p_call;
  PERFORM app.comm_call_ping(p_call);
  RETURN v_status;
END; $$;
--> statement-breakpoint

-- ── Callbacks ────────────────────────────────────────────────────────────────────────────────────────────────────
-- A client asks to be called back: a message in the chat's # General (with the time on the account's clock) and a
-- callback card under it, for the Account Manager.
CREATE FUNCTION app.comm_request_callback(p_sub_account uuid, p_preferred_at timestamptz, p_note text DEFAULT '') RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_agency uuid;
  v_tz text;
  v_conv uuid;
  v_topic uuid;
  v_note text := btrim(regexp_replace(coalesce(p_note, ''), '[\u0001-\u0008\u000b-\u001f\u007f]', '', 'g'));
  v_local timestamp;
  v_when text;
  v_msg uuid;
  v_id uuid;
BEGIN
  IF v_uid IS NULL OR p_sub_account IS NULL OR NOT app.can_access_sub_account(p_sub_account) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  SELECT agency_id, timezone INTO v_agency, v_tz FROM public.sub_accounts WHERE id = p_sub_account;
  IF app.is_agency_member(v_agency) THEN RAISE EXCEPTION 'callbacks are for the client''s people' USING ERRCODE = '42501'; END IF;
  IF p_preferred_at IS NULL OR p_preferred_at < now() - interval '10 minutes' OR p_preferred_at > now() + interval '60 days' THEN
    RAISE EXCEPTION 'pick a time in the next 60 days' USING ERRCODE = '22023';
  END IF;
  IF length(v_note) > 500 THEN RAISE EXCEPTION 'keep the note under 500 characters' USING ERRCODE = '22023'; END IF;
  IF (SELECT count(*) FROM public.comm_callbacks cb WHERE cb.requested_by = v_uid AND cb.created_at > now() - interval '1 day') >= 10 THEN
    RAISE EXCEPTION 'you''ve asked for a lot of callbacks today; your team will be in touch' USING ERRCODE = '22023';
  END IF;
  v_conv := app.comm_client_conversation(p_sub_account);
  SELECT id INTO v_topic FROM public.comm_topics WHERE conversation_id = v_conv AND is_default;
  BEGIN
    v_local := p_preferred_at AT TIME ZONE v_tz;
  EXCEPTION WHEN OTHERS THEN
    v_tz := 'Asia/Kolkata';
    v_local := p_preferred_at AT TIME ZONE v_tz;
  END;
  v_when := to_char(v_local, 'Dy DD Mon, FMHH12:MI ') || lower(to_char(v_local, 'AM'));
  v_msg := app.comm_post_message(v_topic, 'Requested a callback for ' || v_when || CASE WHEN v_note <> '' THEN E'\n' || v_note ELSE '' END);
  INSERT INTO public.comm_callbacks (agency_id, sub_account_id, conversation_id, message_id, requested_by, assignee_user_id, preferred_at, note)
  VALUES (v_agency, p_sub_account, v_conv, v_msg, v_uid, app.comm_account_manager(p_sub_account), p_preferred_at, v_note)
  RETURNING id INTO v_id;
  PERFORM app.comm_ping(v_conv, v_topic);
  RETURN v_id;
END; $$;
--> statement-breakpoint
-- The team schedules, closes or reopens a callback; the person who asked can cancel their own while it's open.
CREATE FUNCTION app.comm_callback_update(p_callback uuid, p_status text, p_scheduled_for timestamptz DEFAULT NULL) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  cb record;
  v_operator boolean;
  v_topic uuid;
BEGIN
  SELECT * INTO cb FROM public.comm_callbacks WHERE id = p_callback FOR UPDATE;
  IF NOT FOUND OR v_uid IS NULL OR NOT app.comm_can_read_conversation(cb.conversation_id) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  v_operator := app.comm_is_operator(cb.conversation_id);
  IF p_status IS NULL OR p_status NOT IN ('pending', 'scheduled', 'done', 'cancelled') THEN RAISE EXCEPTION 'that isn''t a callback status' USING ERRCODE = '22023'; END IF;
  IF NOT v_operator AND NOT (cb.requested_by = v_uid AND p_status = 'cancelled' AND cb.status IN ('pending', 'scheduled')) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF p_status = 'scheduled' AND (p_scheduled_for IS NULL OR p_scheduled_for < now() - interval '10 minutes' OR p_scheduled_for > now() + interval '90 days') THEN
    RAISE EXCEPTION 'pick a time in the next 90 days' USING ERRCODE = '22023';
  END IF;
  UPDATE public.comm_callbacks SET
    status = p_status,
    scheduled_for = CASE WHEN p_status = 'scheduled' THEN p_scheduled_for WHEN p_status = 'pending' THEN NULL ELSE scheduled_for END,
    done_at = CASE WHEN p_status IN ('done', 'cancelled') THEN now() ELSE NULL END,
    done_by = CASE WHEN p_status IN ('done', 'cancelled') THEN v_uid ELSE NULL END
  WHERE id = p_callback;
  SELECT topic_id INTO v_topic FROM public.comm_messages WHERE id = cb.message_id;
  PERFORM app.comm_ping(cb.conversation_id, v_topic);
END; $$;
--> statement-breakpoint

-- A chat's callback cards (newest first) with the people's names, for whoever reads the chat.
CREATE FUNCTION app.comm_callback_cards(p_conversation uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
      'id', cb.id, 'message_id', cb.message_id, 'status', cb.status, 'preferred_at', cb.preferred_at, 'scheduled_for', cb.scheduled_for,
      'note', cb.note, 'requested_by', cb.requested_by, 'requester', app.comm_person_name(cb.requested_by),
      'assignee', CASE WHEN cb.assignee_user_id IS NULL THEN NULL ELSE app.comm_person_name(cb.assignee_user_id) END,
      'done_at', cb.done_at, 'done_by', CASE WHEN cb.done_by IS NULL THEN NULL ELSE app.comm_person_name(cb.done_by) END
    ) ORDER BY cb.created_at DESC), '[]'::jsonb)
  FROM (SELECT * FROM public.comm_callbacks x WHERE x.conversation_id = p_conversation AND app.comm_can_read_conversation(p_conversation)
        ORDER BY x.created_at DESC LIMIT 200) cb;
$$;
--> statement-breakpoint

-- ── Voice notes ──────────────────────────────────────────────────────────────────────────────────────────────────
-- Marks the person's own just-sent message (one audio file, in a client's chat) as a voice note for the Account Manager.
CREATE FUNCTION app.comm_voice_note_record(p_message uuid, p_duration_ms int) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  m record;
  v_att uuid;
  v_id uuid;
BEGIN
  SELECT x.*, c.kind AS ckind INTO m FROM public.comm_messages x JOIN public.comm_conversations c ON c.id = x.conversation_id WHERE x.id = p_message;
  IF NOT FOUND OR v_uid IS NULL OR m.author_user_id IS DISTINCT FROM v_uid OR m.kind <> 'user' OR m.ckind <> 'client'
    OR m.deleted_at IS NOT NULL OR m.created_at < now() - interval '10 minutes' THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  SELECT a.id INTO v_att FROM public.comm_attachments a WHERE a.message_id = p_message AND a.mime LIKE 'audio/%';
  IF v_att IS NULL OR (SELECT count(*) FROM public.comm_attachments a WHERE a.message_id = p_message) <> 1 THEN
    RAISE EXCEPTION 'a voice note is one recording' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.comm_voice_notes (agency_id, sub_account_id, conversation_id, message_id, attachment_id, created_by, for_user_id, duration_ms)
  VALUES (m.agency_id, m.sub_account_id, m.conversation_id, p_message, v_att, v_uid,
    CASE WHEN app.is_agency_member(m.agency_id) THEN NULL ELSE app.comm_account_manager(m.sub_account_id) END,
    greatest(0, least(coalesce(p_duration_ms, 0), 600000)))
  ON CONFLICT (message_id) DO NOTHING
  RETURNING id INTO v_id;
  PERFORM app.comm_ping(m.conversation_id, m.topic_id);
  RETURN v_id;
END; $$;
--> statement-breakpoint

-- ── Push right away (app_service) ────────────────────────────────────────────────────────────────────────────────
-- An incoming call, a callback request or a voice note pushes to its one person once, at once (the server calls this
-- right after the person's own write went through): the callee's or Account Manager's devices.
CREATE FUNCTION app.comm_call_alert_claim(p_kind text, p_id uuid) RETURNS TABLE (user_id uuid, title text, body text, link text, tag text, subs jsonb)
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
        ELSE app.comm_person_name(r.caller_user_id) || ' is calling you back' END, 200),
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

-- ── Grants ───────────────────────────────────────────────────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION
  app.comm_call_in_hours(text[], text, text, text, timestamptz), app.comm_account_manager(uuid), app.comm_call_expire(uuid),
  app.comm_call_state(uuid, uuid), app.comm_call_ping(uuid), app.comm_call_save_settings(uuid, uuid, boolean, text[], text, text, text),
  app.comm_call_set_status(uuid, text), app.comm_call_availability(uuid), app.comm_call_start(uuid, text), app.comm_call_back(uuid, text),
  app.comm_call_get(uuid), app.comm_call_incoming(), app.comm_call_answer(uuid, text), app.comm_call_end(uuid, text),
  app.comm_request_callback(uuid, timestamptz, text), app.comm_callback_update(uuid, text, timestamptz),
  app.comm_callback_cards(uuid), app.comm_voice_note_record(uuid, int), app.comm_call_alert_claim(text, uuid)
FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION
  app.comm_call_in_hours(text[], text, text, text, timestamptz),
  app.comm_call_save_settings(uuid, uuid, boolean, text[], text, text, text), app.comm_call_set_status(uuid, text),
  app.comm_call_availability(uuid), app.comm_call_start(uuid, text), app.comm_call_back(uuid, text), app.comm_call_get(uuid),
  app.comm_call_incoming(), app.comm_call_answer(uuid, text), app.comm_call_end(uuid, text),
  app.comm_request_callback(uuid, timestamptz, text), app.comm_callback_update(uuid, text, timestamptz), app.comm_callback_cards(uuid),
  app.comm_voice_note_record(uuid, int)
TO authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.comm_call_alert_claim(text, uuid) TO app_service;
