-- Push notifications on people's devices (docs/PUSH.md).

-- Personal, like a person's own calendar: each person sees and removes only their own devices. Saving goes through
-- app.push_subscribe, so a browser that changes hands moves its endpoint to the new person.
ALTER TABLE public.push_subscriptions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY push_subscriptions_own ON public.push_subscriptions FOR ALL TO authenticated
  USING (user_id = (SELECT auth.uid())) WITH CHECK (user_id = (SELECT auth.uid()));
--> statement-breakpoint
REVOKE ALL ON public.push_subscriptions FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT, DELETE ON public.push_subscriptions TO authenticated;
--> statement-breakpoint

-- Only the tick's functions read and move it.
ALTER TABLE public.push_state ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.push_state FROM anon, authenticated;
--> statement-breakpoint
INSERT INTO public.push_state (id, messages_until) VALUES (1, now()) ON CONFLICT (id) DO NOTHING;
--> statement-breakpoint

-- The browsers' push services; anything else is refused (we post to the address, so it must not reach other hosts).
CREATE FUNCTION app.push_endpoint_ok(p_endpoint text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT coalesce(length(p_endpoint) <= 1000 AND p_endpoint ~ '^https://(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com|[a-z0-9.-]+\.push\.apple\.com)/', false);
$$;
--> statement-breakpoint

-- Saves this device for the signed-in person (up to 10 devices each; the oldest goes).
CREATE FUNCTION app.push_subscribe(p_endpoint text, p_p256dh text, p_auth text, p_label text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_me uuid := auth.uid();
  v_id uuid;
BEGIN
  IF v_me IS NULL THEN RAISE EXCEPTION 'not signed in' USING ERRCODE = '42501'; END IF;
  IF NOT app.push_endpoint_ok(p_endpoint) THEN RAISE EXCEPTION 'unsupported push service' USING ERRCODE = '22023'; END IF;
  IF p_p256dh !~ '^[A-Za-z0-9_-]{80,100}$' OR p_auth !~ '^[A-Za-z0-9_-]{16,32}$' THEN
    RAISE EXCEPTION 'bad push keys' USING ERRCODE = '22023';
  END IF;
  DELETE FROM public.push_subscriptions WHERE endpoint = p_endpoint;
  INSERT INTO public.push_subscriptions (user_id, endpoint, p256dh, auth, label)
  VALUES (v_me, p_endpoint, p_p256dh, p_auth, left(coalesce(nullif(trim(p_label), ''), 'This device'), 80))
  RETURNING id INTO v_id;
  DELETE FROM public.push_subscriptions WHERE id IN (
    SELECT id FROM public.push_subscriptions WHERE user_id = v_me ORDER BY created_at DESC OFFSET 10);
  RETURN v_id;
END; $$;
--> statement-breakpoint

-- What the every-minute tick sends (withService): team alerts not pushed yet (the last hour), and new messages in
-- conversations assigned to someone, one per person and conversation (the newest, with how many came in). Only for
-- people with a device, and for messages only while they can still open the account's conversations. Messages are
-- read from where the last run stopped (up to 5 seconds ago), at most 10 minutes back, so a pause never floods anyone.
CREATE FUNCTION app.push_due(p_limit int)
RETURNS TABLE (kind text, user_id uuid, title text, body text, link text, tag text, subs jsonb)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_from timestamptz;
  -- A few seconds behind, so a message whose transaction commits just after this run isn't skipped.
  v_to timestamptz := now() - interval '5 seconds';
  v_limit int := greatest(1, least(coalesce(p_limit, 100), 500));
BEGIN
  RETURN QUERY
  WITH claimed AS (
    UPDATE public.team_notifications n SET pushed_at = now()
    WHERE n.id IN (
      SELECT x.id FROM public.team_notifications x
      WHERE x.pushed_at IS NULL AND x.created_at > now() - interval '1 hour'
      ORDER BY x.created_at
      LIMIT v_limit
      FOR UPDATE SKIP LOCKED)
    RETURNING n.*)
  SELECT 'alert'::text, c.user_id, c.title, c.body, c.link, ('alert-' || c.id)::text,
    (SELECT jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth)) FROM public.push_subscriptions s WHERE s.user_id = c.user_id)
  FROM claimed c
  WHERE EXISTS (SELECT 1 FROM public.push_subscriptions s WHERE s.user_id = c.user_id);

  -- Old alerts nobody will be pushed (no device then) leave the partial index.
  UPDATE public.team_notifications SET pushed_at = now() WHERE pushed_at IS NULL AND created_at <= now() - interval '1 hour';

  SELECT st.messages_until INTO v_from FROM public.push_state st WHERE st.id = 1 FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN RETURN; END IF;  -- another run is reading messages
  v_from := greatest(v_from, v_to - interval '10 minutes');
  UPDATE public.push_state SET messages_until = v_to WHERE id = 1;

  RETURN QUERY
  WITH fresh AS (
    SELECT m.id, m.sub_account_id, m.agency_id, m.conversation_id, m.channel, m.subject, m.body, m.created_at, cv.assigned_user_id AS u, cv.contact_id
    FROM public.messages m
    JOIN public.conversations cv ON cv.id = m.conversation_id
    WHERE m.direction = 'inbound' AND m.created_at > v_from AND m.created_at <= v_to AND cv.assigned_user_id IS NOT NULL
      AND EXISTS (SELECT 1 FROM public.push_subscriptions s WHERE s.user_id = cv.assigned_user_id)
  ), latest AS (
    SELECT DISTINCT ON (f.u, f.conversation_id) f.*, count(*) OVER (PARTITION BY f.u, f.conversation_id) AS n
    FROM fresh f
    ORDER BY f.u, f.conversation_id, f.created_at DESC
  )
  SELECT 'message'::text, l.u,
    left(coalesce(nullif(trim(concat_ws(' ', ct.first_name, ct.last_name)), ''), ct.email, ct.phone, 'A contact')
      || CASE l.channel WHEN 'whatsapp' THEN ' · WhatsApp' WHEN 'whatsapp_qr' THEN ' · WhatsApp' WHEN 'email' THEN ' · Email'
           WHEN 'chat' THEN ' · Chat' WHEN 'facebook' THEN ' · Facebook' WHEN 'instagram' THEN ' · Instagram' ELSE '' END, 200),
    left(CASE WHEN l.n > 1 THEN l.n || ' new messages. Latest: ' ELSE '' END
      || coalesce(nullif(trim(CASE WHEN l.channel = 'email' THEN coalesce(nullif(l.subject, ''), l.body) ELSE l.body END), ''), 'Sent a file'), 300),
    '/s/' || l.sub_account_id || '/conversations?c=' || l.conversation_id,
    'conv-' || l.conversation_id,
    (SELECT jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth)) FROM public.push_subscriptions s WHERE s.user_id = l.u)
  FROM latest l
  JOIN public.contacts ct ON ct.id = l.contact_id
  WHERE EXISTS (
    SELECT 1 FROM public.memberships mm
    WHERE mm.user_id = l.u AND mm.agency_id = l.agency_id AND mm.status = 'active'
      AND (mm.sub_account_id IS NULL OR mm.sub_account_id = l.sub_account_id)
      AND app.membership_grants(mm.id, 'conversations.view'))
  LIMIT v_limit;
END; $$;
--> statement-breakpoint

-- After each send (withService): a device the push service says is gone is removed; ten failures in a row too.
CREATE FUNCTION app.push_sent(p_endpoint text, p_ok boolean, p_gone boolean) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_gone THEN
    DELETE FROM public.push_subscriptions WHERE endpoint = p_endpoint;
  ELSIF p_ok THEN
    UPDATE public.push_subscriptions SET last_sent_at = now(), failures = 0 WHERE endpoint = p_endpoint;
  ELSE
    UPDATE public.push_subscriptions SET failures = failures + 1 WHERE endpoint = p_endpoint;
    DELETE FROM public.push_subscriptions WHERE endpoint = p_endpoint AND failures >= 10;
  END IF;
END; $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.push_endpoint_ok(text), app.push_subscribe(text, text, text, text), app.push_due(int), app.push_sent(text, boolean, boolean) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.push_subscribe(text, text, text, text) TO authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.push_due(int), app.push_sent(text, boolean, boolean) TO app_service;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.push_endpoint_ok(text) TO authenticated, app_service;
