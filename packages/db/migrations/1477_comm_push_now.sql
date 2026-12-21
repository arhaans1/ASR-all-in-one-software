-- Chat and DM pushes go out at once and reach every device (docs/COMM-HUB.md "Push").
--
-- 1. Sent the moment a message is posted: the app calls app.comm_push_claim(message) right after the person's own post
--    went through (after() in the server action), with urgency high so sleeping phones wake up. The every-minute tick
--    (app.comm_push_due) stays as the fallback for anything that wasn't sent that way. A queue row is claimed once, so
--    nobody gets the same message twice.
-- 2. Being on the topic somewhere no longer holds a push back. Presence is per person, not per device, so a chat open on
--    the desktop (or closed less than 90 seconds ago) silenced the phone. Each push now carries its topic, and the
--    device's own service worker skips showing it only when that device has a visible, focused window on that topic.
--    Muted chats and thread rules still apply.

DROP FUNCTION app.comm_push_due(int);
--> statement-breakpoint

-- The notifications for messages already claimed from comm_push_queue: one row per person with their devices. Internal
-- (only the two functions below call it).
CREATE FUNCTION app.comm_push_rows(p_ids uuid[]) RETURNS TABLE (kind text, user_id uuid, title text, body text, link text, tag text, topic_id uuid, subs jsonb)
LANGUAGE plpgsql STABLE SET search_path = '' AS $$
#variable_conflict use_column
BEGIN
  IF p_ids IS NULL OR cardinality(p_ids) = 0 THEN RETURN; END IF;
  RETURN QUERY
  WITH msgs AS (
    SELECT m.*, c.kind AS ckind, c.name AS cname, c.sub_account_id AS csub, t.name AS tname, t.is_default AS tdefault,
      (SELECT s.name FROM public.sub_accounts s WHERE s.id = c.sub_account_id) AS client_name,
      app.comm_person_name(m.author_user_id) AS author_name,
      EXISTS (SELECT 1 FROM public.comm_attachments a WHERE a.message_id = m.id) AS has_files
    FROM public.comm_messages m
    JOIN public.comm_conversations c ON c.id = m.conversation_id
    JOIN public.comm_topics t ON t.id = m.topic_id
    WHERE m.id = ANY (p_ids) AND m.deleted_at IS NULL AND m.kind = 'user'),
  rcpt AS (
    SELECT m.id AS mid, p.user_id AS uid, p.side
    FROM msgs m CROSS JOIN LATERAL app.comm_participant_ids(m.conversation_id) p
    WHERE p.user_id IS DISTINCT FROM m.author_user_id
      AND (m.parent_id IS NULL OR m.also_in_topic OR p.user_id = ANY (m.mentions)
        OR EXISTS (SELECT 1 FROM public.comm_messages r WHERE (r.id = m.parent_id OR r.parent_id = m.parent_id) AND r.author_user_id = p.user_id))
      AND (p.user_id = ANY (m.mentions) OR NOT EXISTS (
        SELECT 1 FROM public.comm_conversation_members g WHERE g.conversation_id = m.conversation_id AND g.user_id = p.user_id AND g.muted))
      AND EXISTS (SELECT 1 FROM public.push_subscriptions s WHERE s.user_id = p.user_id))
  SELECT 'comm'::text, r.uid,
    left(CASE m.ckind
      WHEN 'client' THEN coalesce(m.client_name, 'Client') || ' · #' || m.tname
      WHEN 'internal_team' THEN 'Internal Team' || CASE WHEN m.tdefault THEN '' ELSE ' · #' || m.tname END
      WHEN 'internal_group' THEN coalesce(m.cname, 'Group') || CASE WHEN m.tdefault THEN '' ELSE ' · #' || m.tname END
      WHEN 'client_dm' THEN m.author_name || CASE WHEN r.side = 'agency' THEN ' · ' || coalesce(m.client_name, 'Client') ELSE '' END
      ELSE m.author_name END, 200),
    left(CASE WHEN m.ckind IN ('dm', 'client_dm') THEN '' ELSE m.author_name || ': ' END
      || CASE WHEN m.body = '' AND m.has_files THEN 'Sent a file' ELSE left(regexp_replace(m.body, '\s+', ' ', 'g'), 140) END, 300),
    CASE WHEN r.side = 'client' AND m.ckind = 'client_dm' THEN '/s/' || m.csub || '/team-chat?dm=' || m.author_user_id
      WHEN r.side = 'client' THEN '/s/' || m.csub || '/team-chat?topic=' || m.topic_id
      ELSE '/agency/' || m.agency_id || '/chat?' || CASE m.ckind
        WHEN 'client' THEN 'c=' || m.csub
        WHEN 'client_dm' THEN 'c=' || m.csub || '&dm=' || m.author_user_id
        WHEN 'internal_team' THEN 'team=internal'
        WHEN 'internal_group' THEN 'team=group:' || m.conversation_id
        ELSE 'team=dm:' || m.author_user_id END || '&topic=' || m.topic_id END
      || CASE WHEN m.parent_id IS NOT NULL THEN '&thread=' || m.parent_id ELSE '' END,
    'comm-' || m.conversation_id,
    m.topic_id,
    (SELECT jsonb_agg(jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth)) FROM public.push_subscriptions s WHERE s.user_id = r.uid)
  FROM rcpt r JOIN msgs m ON m.id = r.mid;
END; $$;
--> statement-breakpoint

-- The every-minute tick's fallback: messages at least 2 seconds old that nothing sent yet (the post's own push usually
-- claimed them already).
CREATE FUNCTION app.comm_push_due(p_limit int) RETURNS TABLE (kind text, user_id uuid, title text, body text, link text, tag text, topic_id uuid, subs jsonb)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_limit int := greatest(1, least(coalesce(p_limit, 100), 500));
  v_ids uuid[];
BEGIN
  UPDATE public.comm_push_queue SET claimed_at = now() WHERE claimed_at IS NULL AND created_at <= now() - interval '1 hour';
  DELETE FROM public.comm_push_queue WHERE claimed_at < now() - interval '1 day';
  WITH claimed AS (
    UPDATE public.comm_push_queue q SET claimed_at = now()
    WHERE q.message_id IN (
      SELECT x.message_id FROM public.comm_push_queue x
      WHERE x.claimed_at IS NULL AND x.created_at <= now() - interval '2 seconds'
      ORDER BY x.created_at LIMIT v_limit FOR UPDATE SKIP LOCKED)
    RETURNING q.message_id)
  SELECT array_agg(c.message_id) INTO v_ids FROM claimed c;
  RETURN QUERY SELECT * FROM app.comm_push_rows(v_ids);
END; $$;
--> statement-breakpoint

-- One message's push, right after it was posted (the server, after the person's own app.comm_post_message went through).
-- Claims its queue row only if the tick hasn't yet; returns nothing otherwise.
CREATE FUNCTION app.comm_push_claim(p_message uuid) RETURNS TABLE (kind text, user_id uuid, title text, body text, link text, tag text, topic_id uuid, subs jsonb)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE v_ids uuid[];
BEGIN
  IF p_message IS NULL THEN RETURN; END IF;
  WITH claimed AS (
    UPDATE public.comm_push_queue q SET claimed_at = now()
    WHERE q.message_id = p_message AND q.claimed_at IS NULL
    RETURNING q.message_id)
  SELECT array_agg(c.message_id) INTO v_ids FROM claimed c;
  RETURN QUERY SELECT * FROM app.comm_push_rows(v_ids);
END; $$;
--> statement-breakpoint

-- The chat was hidden, closed or left: the person is no longer looking at that topic (online dots only; pushes no
-- longer depend on it). Only their own row, and only while it still points at that topic.
CREATE FUNCTION app.comm_presence_leave(p_topic uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.comm_presence SET active_topic_id = NULL
  WHERE user_id = auth.uid() AND active_topic_id IS NOT NULL AND (p_topic IS NULL OR active_topic_id = p_topic);
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.comm_push_rows(uuid[]), app.comm_push_due(int), app.comm_push_claim(uuid), app.comm_presence_leave(uuid)
FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.comm_push_due(int), app.comm_push_claim(uuid) TO app_service;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.comm_presence_leave(uuid) TO authenticated;
