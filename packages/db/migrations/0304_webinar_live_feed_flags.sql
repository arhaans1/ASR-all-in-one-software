-- A live webinar room gets each message once, when it's new (plus pinned ones every time). So when the host hid a
-- message (or unpinned or highlighted one) after it had reached a room, open rooms kept showing it as it was until
-- the attendee reloaded: an abusive message hidden by the host stayed on screen. The feed now also sends the
-- current flags of every flagged message the attendee can see ('flags': id → pinned, highlighted, hidden); the
-- room applies them to the messages it has. Otherwise as in 0050.
CREATE OR REPLACE FUNCTION app.webinar_live_feed(p_registration_id uuid, p_after timestamptz) RETURNS jsonb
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
    ), '[]'::jsonb),
    -- Pinned, highlighted and hidden as they are now, for every flagged message the attendee can see: messages
    -- arrive once (created after p_after), so a flag the host sets or clears later reaches open rooms only this way.
    'flags', coalesce((
      SELECT jsonb_object_agg(m.id, jsonb_build_object('pinned', m.pinned, 'highlighted', m.highlighted, 'hidden', m.hidden))
      FROM public.webinar_live_messages m
      WHERE m.webinar_id = w.id AND m.session_at = r.session_at AND (m.pinned OR m.highlighted OR m.hidden)
        AND (m.kind = 'chat' OR m.registration_id = r.id
             OR (m.kind = 'answer' AND (NOT m.private OR EXISTS (SELECT 1 FROM public.webinar_live_messages q WHERE q.id = m.reply_to AND q.registration_id = r.id))))
    ), '{}'::jsonb))
  FROM public.webinar_registrations r JOIN public.webinars w ON w.id = r.webinar_id
  WHERE r.id = p_registration_id;
$$;
