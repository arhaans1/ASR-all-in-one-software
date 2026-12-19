ALTER TABLE "comm_call_signals" ADD COLUMN "caller_candidates" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "comm_call_signals" ADD COLUMN "callee_candidates" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "comm_call_signals" ADD COLUMN "restart_seq" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "comm_call_signals" ADD COLUMN "restart_offer" text;--> statement-breakpoint
ALTER TABLE "comm_call_signals" ADD COLUMN "restart_answer" text;--> statement-breakpoint
ALTER TABLE "comm_calls" ADD COLUMN "end_reason" text;--> statement-breakpoint
ALTER TABLE "comm_calls" ADD COLUMN "relayed" boolean;--> statement-breakpoint
ALTER TABLE "comm_call_signals" ADD CONSTRAINT "comm_call_signals_restart_check" CHECK (("comm_call_signals"."restart_offer" is null or length("comm_call_signals"."restart_offer") between 1 and 20000) and ("comm_call_signals"."restart_answer" is null or length("comm_call_signals"."restart_answer") between 1 and 20000));--> statement-breakpoint
ALTER TABLE "comm_call_signals" ADD CONSTRAINT "comm_call_signals_candidates_check" CHECK (jsonb_typeof("comm_call_signals"."caller_candidates") = 'array' and jsonb_array_length("comm_call_signals"."caller_candidates") <= 200 and jsonb_typeof("comm_call_signals"."callee_candidates") = 'array' and jsonb_array_length("comm_call_signals"."callee_candidates") <= 200);--> statement-breakpoint
ALTER TABLE "comm_calls" ADD CONSTRAINT "comm_calls_end_reason_check" CHECK ("comm_calls"."end_reason" is null or "comm_calls"."end_reason" in ('hung_up', 'declined', 'cancelled', 'no_answer', 'no_route', 'dropped', 'page_closed', 'timed_out'));--> statement-breakpoint
-- Calls connect reliably (docs/COMM-HUB.md "Calls, callbacks and voice notes"): ICE candidates found late are
-- trickled to the other side, a dropped connection reconnects with an ICE restart, and every ended call records why.

-- Calls nobody picked up within a minute count as missed; calls left open for 4 hours (a closed tab) as ended.
CREATE OR REPLACE FUNCTION app.comm_call_expire(p_user uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  WITH gone AS (
    UPDATE public.comm_calls c SET status = 'missed', ended_at = now(), end_reason = 'no_answer'
    WHERE c.status = 'ringing' AND c.created_at < now() - interval '60 seconds' AND (c.callee_user_id = p_user OR c.caller_user_id = p_user)
    RETURNING c.id)
  DELETE FROM public.comm_call_signals s USING gone WHERE s.call_id = gone.id;
  WITH gone AS (
    UPDATE public.comm_calls c SET status = 'ended', ended_at = now(), end_reason = 'timed_out'
    WHERE c.status = 'accepted' AND c.answered_at < now() - interval '4 hours' AND (c.callee_user_id = p_user OR c.caller_user_id = p_user)
    RETURNING c.id)
  DELETE FROM public.comm_call_signals s USING gone WHERE s.call_id = gone.id;
END; $$;
--> statement-breakpoint
-- A call as one of its two people sees it (with the other side's session description and late ICE candidates, and
-- the latest reconnect offer or answer), or null.
CREATE OR REPLACE FUNCTION app.comm_call_get(p_call uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  c record;
  v_caller boolean;
BEGIN
  IF v_uid IS NULL THEN RETURN NULL; END IF;
  PERFORM app.comm_call_expire(v_uid);
  SELECT x.*, sg.offer_sdp, sg.answer_sdp, sg.caller_candidates, sg.callee_candidates, sg.restart_seq, sg.restart_offer, sg.restart_answer,
    s.name AS client_name INTO c
  FROM public.comm_calls x
  JOIN public.sub_accounts s ON s.id = x.sub_account_id
  LEFT JOIN public.comm_call_signals sg ON sg.call_id = x.id
  WHERE x.id = p_call AND (x.caller_user_id = v_uid OR x.callee_user_id = v_uid);
  IF NOT FOUND THEN RETURN NULL; END IF;
  v_caller := c.caller_user_id = v_uid;
  RETURN jsonb_build_object(
    'id', c.id, 'agency_id', c.agency_id, 'sub_account_id', c.sub_account_id, 'conversation_id', c.conversation_id,
    'direction', c.direction, 'status', c.status, 'role', CASE WHEN v_caller THEN 'caller' ELSE 'callee' END,
    'caller', jsonb_build_object('id', c.caller_user_id, 'name', app.comm_person_name(c.caller_user_id)),
    'callee', jsonb_build_object('id', c.callee_user_id, 'name', app.comm_person_name(c.callee_user_id)),
    'client_name', c.client_name, 'callback_id', c.callback_id,
    'created_at', c.created_at, 'answered_at', c.answered_at, 'ended_at', c.ended_at,
    'end_reason', c.end_reason, 'relayed', c.relayed,
    -- Each side reads only the other's description: the callee the offer, the caller the answer.
    'offer', CASE WHEN NOT v_caller AND c.status = 'ringing' THEN c.offer_sdp END,
    'answer', CASE WHEN v_caller AND c.status = 'accepted' THEN c.answer_sdp END,
    -- ...and the other side's late candidates: the caller's to the callee while ringing or on the call, the callee's
    -- to the caller once answered.
    'candidates', CASE
      WHEN NOT v_caller AND c.status IN ('ringing', 'accepted') THEN coalesce(c.caller_candidates, '[]'::jsonb)
      WHEN v_caller AND c.status = 'accepted' THEN coalesce(c.callee_candidates, '[]'::jsonb)
      ELSE '[]'::jsonb END,
    'restart', CASE WHEN c.status = 'accepted' AND coalesce(c.restart_seq, 0) > 0 THEN jsonb_build_object(
      'seq', c.restart_seq,
      'offer', CASE WHEN NOT v_caller THEN c.restart_offer END,
      'answer', CASE WHEN v_caller THEN c.restart_answer END) END);
END; $$;
--> statement-breakpoint
-- ICE candidates one side found after its description went out: appended to that side's list (each a browser
-- RTCIceCandidateInit: candidate, sdpMid, sdpMLineIndex, usernameFragment), while the call rings or is on.
CREATE FUNCTION app.comm_call_candidates(p_call uuid, p_candidates jsonb) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  c record;
  v_add jsonb;
BEGIN
  SELECT * INTO c FROM public.comm_calls WHERE id = p_call AND (caller_user_id = v_uid OR callee_user_id = v_uid);
  IF NOT FOUND OR v_uid IS NULL THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF c.status NOT IN ('ringing', 'accepted') THEN RETURN; END IF;
  IF jsonb_typeof(p_candidates) IS DISTINCT FROM 'array' OR jsonb_array_length(p_candidates) > 50 THEN
    RAISE EXCEPTION 'too many candidates' USING ERRCODE = '22023';
  END IF;
  -- Only the four known fields, each candidate line at most 1,000 characters.
  SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
      'candidate', e->>'candidate',
      'sdpMid', left(e->>'sdpMid', 64),
      'sdpMLineIndex', CASE WHEN jsonb_typeof(e->'sdpMLineIndex') = 'number' THEN (e->>'sdpMLineIndex')::int END,
      'usernameFragment', left(e->>'usernameFragment', 256)))), '[]'::jsonb)
  INTO v_add
  FROM jsonb_array_elements(p_candidates) e
  WHERE jsonb_typeof(e) = 'object' AND length(coalesce(e->>'candidate', '')) BETWEEN 1 AND 1000;
  IF jsonb_array_length(v_add) = 0 THEN RETURN; END IF;
  IF c.caller_user_id = v_uid THEN
    UPDATE public.comm_call_signals SET caller_candidates = caller_candidates || v_add
    WHERE call_id = p_call AND jsonb_array_length(caller_candidates) + jsonb_array_length(v_add) <= 200;
  ELSE
    UPDATE public.comm_call_signals SET callee_candidates = callee_candidates || v_add
    WHERE call_id = p_call AND jsonb_array_length(callee_candidates) + jsonb_array_length(v_add) <= 200;
  END IF;
  PERFORM app.comm_call_ping(p_call);
END; $$;
--> statement-breakpoint
-- Reconnecting a call whose connection dropped (an ICE restart): the caller sends a new offer (p_seq null; returns
-- its number), the callee answers that number. Only while the call is on.
CREATE FUNCTION app.comm_call_restart(p_call uuid, p_seq int, p_sdp text) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  c record;
  v_seq int;
BEGIN
  SELECT * INTO c FROM public.comm_calls WHERE id = p_call AND (caller_user_id = v_uid OR callee_user_id = v_uid) FOR UPDATE;
  IF NOT FOUND OR v_uid IS NULL THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF c.status <> 'accepted' THEN RAISE EXCEPTION 'this call has ended' USING ERRCODE = '22023'; END IF;
  IF length(coalesce(p_sdp, '')) NOT BETWEEN 1 AND 20000 THEN RAISE EXCEPTION 'the call couldn''t reconnect' USING ERRCODE = '22023'; END IF;
  IF c.caller_user_id = v_uid THEN
    IF p_seq IS NOT NULL THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
    UPDATE public.comm_call_signals SET restart_seq = restart_seq + 1, restart_offer = p_sdp, restart_answer = NULL
    WHERE call_id = p_call RETURNING restart_seq INTO v_seq;
  ELSE
    UPDATE public.comm_call_signals SET restart_answer = p_sdp
    WHERE call_id = p_call AND restart_seq = p_seq AND restart_offer IS NOT NULL AND restart_answer IS NULL
    RETURNING restart_seq INTO v_seq;
    IF v_seq IS NULL THEN RAISE EXCEPTION 'a newer reconnect is under way' USING ERRCODE = '22023'; END IF;
  END IF;
  IF v_seq IS NULL THEN RAISE EXCEPTION 'this call has ended' USING ERRCODE = '22023'; END IF;
  PERFORM app.comm_call_ping(p_call);
  RETURN v_seq;
END; $$;
--> statement-breakpoint
-- The call's audio is flowing: records whether it went through a TURN relay (either person, while the call is on).
CREATE FUNCTION app.comm_call_connected(p_call uuid, p_relayed boolean) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL OR NOT EXISTS (SELECT 1 FROM public.comm_calls WHERE id = p_call AND (caller_user_id = v_uid OR callee_user_id = v_uid)) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  UPDATE public.comm_calls SET relayed = coalesce(relayed, false) OR coalesce(p_relayed, false)
  WHERE id = p_call AND status = 'accepted' AND relayed IS DISTINCT FROM (coalesce(relayed, false) OR coalesce(p_relayed, false));
END; $$;
--> statement-breakpoint
-- Declining, hanging up, or a call nobody answered (p_reason 'missed', from the caller after the ring timed out;
-- 'failed' when the connection never came up or dropped). Either person on the call. p_detail says why, in more
-- detail (end_reason); when it's missing or unknown, the reason follows from the status.
DROP FUNCTION app.comm_call_end(uuid, text);
--> statement-breakpoint
CREATE FUNCTION app.comm_call_end(p_call uuid, p_reason text DEFAULT NULL, p_detail text DEFAULT NULL) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_uid uuid := auth.uid();
  c record;
  v_status text;
  v_why text;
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
  v_why := CASE
    WHEN v_status = 'declined' THEN 'declined'
    WHEN v_status = 'missed' THEN 'no_answer'
    WHEN v_status = 'cancelled' THEN CASE WHEN p_detail = 'page_closed' THEN 'page_closed' ELSE 'cancelled' END
    WHEN v_status = 'failed' THEN CASE WHEN p_detail IN ('no_route', 'dropped') THEN p_detail
      WHEN c.status = 'accepted' THEN 'dropped' ELSE 'no_route' END
    ELSE CASE WHEN p_detail IN ('page_closed', 'dropped', 'no_route') THEN p_detail ELSE 'hung_up' END END;
  UPDATE public.comm_calls SET status = v_status, ended_at = now(), ended_by = v_uid, end_reason = v_why WHERE id = p_call;
  DELETE FROM public.comm_call_signals WHERE call_id = p_call;
  PERFORM app.comm_call_ping(p_call);
  RETURN v_status;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.comm_call_candidates(uuid, jsonb), app.comm_call_restart(uuid, int, text), app.comm_call_connected(uuid, boolean),
  app.comm_call_end(uuid, text, text) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.comm_call_candidates(uuid, jsonb), app.comm_call_restart(uuid, int, text), app.comm_call_connected(uuid, boolean),
  app.comm_call_end(uuid, text, text) TO authenticated;
