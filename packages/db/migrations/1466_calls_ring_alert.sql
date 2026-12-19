-- Calls ring like a phone (docs/COMM-HUB.md "Calls, callbacks and voice notes"): while a call rings, the callee's
-- devices get the incoming-call push again every 2 seconds; once it stops ringing, a last push replaces it with
-- "Missed call" (nobody answered, or the caller gave up) or quietly with "Answered" / "Declined".
-- For the server's push sender only (app_service), right after the caller's own app.comm_call_start / comm_call_back
-- and app.comm_call_alert_claim went through. Gives the callee's push addresses and the call's state, nothing else.
CREATE FUNCTION app.comm_call_ring_state(p_id uuid)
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
    left(CASE WHEN r.direction = 'to_agency' THEN v_client || ' is calling' ELSE v_caller || ' is calling you back' END, 200),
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
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.comm_call_ring_state(uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.comm_call_ring_state(uuid) TO app_service;
