-- Website chat widget (docs/CONVERSATIONS.md "Website chat widget"): visitors chat from the client's website; their messages
-- land in Conversations on the "chat" channel and the team's chat replies show in the widget.
-- The channel row (kind 'chat') holds the widget's look in settings: title, greeting, color, askPhone, enabled.

-- Public: the widget's look, only while it's switched on.
CREATE FUNCTION app.chat_widget(p_channel_id uuid)
RETURNS TABLE (title text, greeting text, color text, ask_phone boolean, business text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT left(coalesce(nullif(m.settings ->> 'title', ''), 'Chat with us'), 60),
    left(coalesce(m.settings ->> 'greeting', ''), 300),
    CASE WHEN (m.settings ->> 'color') ~ '^#[0-9a-fA-F]{6}$' THEN m.settings ->> 'color' ELSE '#2563eb' END,
    coalesce((m.settings ->> 'askPhone')::boolean, false),
    s.name
  FROM public.messaging_channels m JOIN public.sub_accounts s ON s.id = m.sub_account_id
  WHERE m.id = p_channel_id AND m.kind = 'chat' AND coalesce((m.settings ->> 'enabled')::boolean, true) AND s.status = 'active';
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.chat_widget(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.chat_widget(uuid) TO anon, app_service;
--> statement-breakpoint

-- Public: a visitor starts a chat with their name, email (and phone) and first message. The contact is found by email
-- or phone (or added, source "Chat widget"); the message goes into their conversation. Returns the conversation and
-- the first message's time (the server signs both into the visitor's session).
CREATE FUNCTION app.chat_start(p_channel_id uuid, p_contact jsonb, p_body text)
RETURNS TABLE (conversation_id uuid, started_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  ch record;
  v_body text := btrim(coalesce(p_body, ''));
  v_email text := nullif(lower(btrim(p_contact ->> 'email')), '');
  v_phone text := nullif(btrim(p_contact ->> 'phone'), '');
  v_name text := btrim(coalesce(p_contact ->> 'name', ''));
  v_contact uuid;
  v_conv uuid;
  v_at timestamptz;
BEGIN
  SELECT m.* INTO ch FROM public.messaging_channels m JOIN public.sub_accounts s ON s.id = m.sub_account_id
  WHERE m.id = p_channel_id AND m.kind = 'chat' AND coalesce((m.settings ->> 'enabled')::boolean, true) AND s.status = 'active';
  IF NOT FOUND THEN RAISE EXCEPTION 'chat is off' USING ERRCODE = 'P0002'; END IF;
  IF length(v_body) NOT BETWEEN 1 AND 2000 OR length(v_name) NOT BETWEEN 1 AND 100
     OR (v_email IS NULL AND v_phone IS NULL)
     OR (v_email IS NOT NULL AND (length(v_email) > 200 OR v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'))
     OR (v_phone IS NOT NULL AND (length(v_phone) > 40 OR length(regexp_replace(v_phone, '\D', '', 'g')) < 7)) THEN
    RAISE EXCEPTION 'invalid chat' USING ERRCODE = '22023';
  END IF;
  -- At most 60 chat messages a minute per account from visitors (floods).
  IF (SELECT count(*) FROM public.messages m WHERE m.sub_account_id = ch.sub_account_id AND m.channel = 'chat'
      AND m.direction = 'inbound' AND m.created_at > now() - interval '1 minute') >= 60 THEN
    RAISE EXCEPTION 'too many chats' USING ERRCODE = 'P0004';
  END IF;

  v_contact := app.upsert_public_contact(ch.agency_id, ch.sub_account_id,
    jsonb_build_object('email', v_email, 'phone', v_phone, 'first_name', split_part(v_name, ' ', 1),
      'last_name', nullif(btrim(substr(v_name, length(split_part(v_name, ' ', 1)) + 1)), '')),
    '{}', 'Chat widget');
  INSERT INTO public.conversations (agency_id, sub_account_id, contact_id) VALUES (ch.agency_id, ch.sub_account_id, v_contact)
  ON CONFLICT (contact_id) DO UPDATE SET status = public.conversations.status
  RETURNING id INTO v_conv;
  INSERT INTO public.messages (agency_id, sub_account_id, conversation_id, direction, channel, body, status)
  VALUES (ch.agency_id, ch.sub_account_id, v_conv, 'inbound', 'chat', v_body, 'received')
  RETURNING created_at INTO v_at;
  RETURN QUERY SELECT v_conv, v_at;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.chat_start(uuid, jsonb, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.chat_start(uuid, jsonb, text) TO anon;
--> statement-breakpoint

-- Server (after checking the signed visitor session): the chat messages since the session started, after the last one
-- the widget has (its exact time, to the microsecond, as `cursor`).
CREATE FUNCTION app.chat_visitor_messages(p_channel_id uuid, p_conversation_id uuid, p_since timestamptz, p_after timestamptz)
RETURNS TABLE (id uuid, direction text, body text, created_at timestamptz, cursor text, sender text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT m.id, m.direction, m.body, m.created_at, to_char(m.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    CASE WHEN m.direction = 'outbound' THEN nullif(split_part(btrim(coalesce(p.full_name, '')), ' ', 1), '') END
  FROM public.messages m
  JOIN public.conversations c ON c.id = m.conversation_id
  JOIN public.messaging_channels ch ON ch.id = p_channel_id AND ch.kind = 'chat' AND ch.sub_account_id = c.sub_account_id
  LEFT JOIN public.profiles p ON p.id = m.sent_by
  WHERE m.conversation_id = p_conversation_id AND m.channel = 'chat' AND m.direction IN ('inbound', 'outbound')
    AND m.created_at >= p_since AND (p_after IS NULL OR m.created_at > p_after)
  ORDER BY m.created_at
  LIMIT 200;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.chat_visitor_messages(uuid, uuid, timestamptz, timestamptz) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.chat_visitor_messages(uuid, uuid, timestamptz, timestamptz) TO app_service;
--> statement-breakpoint

-- Server (after checking the signed visitor session): the visitor's next message. At most 20 in 5 minutes.
CREATE FUNCTION app.chat_visitor_send(p_channel_id uuid, p_conversation_id uuid, p_body text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  c record;
  v_body text := btrim(coalesce(p_body, ''));
  v_id uuid;
BEGIN
  SELECT cv.* INTO c FROM public.conversations cv
  JOIN public.messaging_channels ch ON ch.id = p_channel_id AND ch.kind = 'chat' AND ch.sub_account_id = cv.sub_account_id
    AND coalesce((ch.settings ->> 'enabled')::boolean, true)
  WHERE cv.id = p_conversation_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'chat is off' USING ERRCODE = 'P0002'; END IF;
  IF length(v_body) NOT BETWEEN 1 AND 2000 THEN RAISE EXCEPTION 'invalid chat' USING ERRCODE = '22023'; END IF;
  IF (SELECT count(*) FROM public.messages m WHERE m.conversation_id = c.id AND m.channel = 'chat' AND m.direction = 'inbound'
      AND m.created_at > now() - interval '5 minutes') >= 20 THEN
    RAISE EXCEPTION 'too many messages' USING ERRCODE = 'P0004';
  END IF;
  INSERT INTO public.messages (agency_id, sub_account_id, conversation_id, direction, channel, body, status)
  VALUES (c.agency_id, c.sub_account_id, c.id, 'inbound', 'chat', v_body, 'received')
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.chat_visitor_send(uuid, uuid, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.chat_visitor_send(uuid, uuid, text) TO app_service;
