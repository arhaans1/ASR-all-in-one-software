-- Member chat (docs/COMMUNITY.md "Member chat", Skool / GHL Communities chat): portal members message each other one
-- to one, once the team turns it on for the main community (`communities.member_chat`). Conversations are private to
-- the two members: no RLS policy lets the team (or anyone signed in) read them; everything goes through the portal
-- functions below (withService, after the signed student session). A member can block another; then neither can
-- message the other. Limits against spam: 30 messages per 10 minutes and 20 new conversations a day per member.

ALTER TABLE public.member_chats ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.member_chat_messages ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.member_blocks ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.member_chats, public.member_chat_messages, public.member_blocks FROM anon, authenticated;
--> statement-breakpoint
-- Who talked to whom and blocks are audited (ids only, never message text); messages only when they're deleted.
CREATE TRIGGER audit AFTER INSERT OR DELETE ON public.member_chats FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER DELETE ON public.member_chat_messages FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR DELETE ON public.member_blocks FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint

-- Chat is on: the main community is live and the team turned member chat on.
CREATE FUNCTION app.member_chat_on(p_sub_account_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.communities WHERE sub_account_id = p_sub_account_id AND kind = 'general' AND status = 'published' AND member_chat);
$$;
--> statement-breakpoint

-- Two different members of the account's portal, neither blocking the other, with chat on.
CREATE FUNCTION app.member_can_chat(p_sub_account_id uuid, p_me uuid, p_other uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p_me <> p_other AND app.member_chat_on(p_sub_account_id)
    AND app.student_has_access(p_sub_account_id, p_me) AND app.student_has_access(p_sub_account_id, p_other)
    AND NOT EXISTS (SELECT 1 FROM public.member_blocks b
                    WHERE (b.contact_id = p_me AND b.blocked_contact_id = p_other) OR (b.contact_id = p_other AND b.blocked_contact_id = p_me));
$$;
--> statement-breakpoint

-- Unread messages for the Chats tab badge; null when chat is off (no Chats tab).
CREATE FUNCTION app.student_chat_unread(p_sub_account_id uuid, p_me uuid) RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN NOT app.member_chat_on(p_sub_account_id) OR NOT app.student_has_access(p_sub_account_id, p_me) THEN NULL ELSE (
    SELECT count(*)::int FROM public.member_chats c JOIN public.member_chat_messages m ON m.chat_id = c.id
    WHERE c.sub_account_id = p_sub_account_id AND (c.contact_a = p_me OR c.contact_b = p_me) AND m.sender_contact_id <> p_me
      AND m.created_at > coalesce(CASE WHEN c.contact_a = p_me THEN c.a_read_at ELSE c.b_read_at END, '-infinity')) END;
$$;
--> statement-breakpoint

-- The member's conversations, newest first (up to 100): who, the last message (trimmed), unread count.
CREATE FUNCTION app.student_chats(p_sub_account_id uuid, p_me uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v jsonb;
BEGIN
  IF NOT app.student_has_access(p_sub_account_id, p_me) THEN RETURN NULL; END IF;
  IF NOT app.member_chat_on(p_sub_account_id) THEN RETURN jsonb_build_object('enabled', false, 'chats', '[]'::jsonb); END IF;
  SELECT coalesce(jsonb_agg(x ORDER BY x.last_at DESC), '[]'::jsonb) INTO v FROM (
    SELECT c.id, o.other AS contact_id, app.member_display_name(o.other) AS name, c.last_message_at AS last_at,
      left(lm.body, 120) AS last_body, lm.sender_contact_id = p_me AS last_from_me,
      app.student_has_access(p_sub_account_id, o.other) AS active,
      (SELECT count(*) FROM public.member_chat_messages m WHERE m.chat_id = c.id AND m.sender_contact_id <> p_me
         AND m.created_at > coalesce(CASE WHEN c.contact_a = p_me THEN c.a_read_at ELSE c.b_read_at END, '-infinity'))::int AS unread
    FROM public.member_chats c
    CROSS JOIN LATERAL (SELECT CASE WHEN c.contact_a = p_me THEN c.contact_b ELSE c.contact_a END AS other) o
    LEFT JOIN LATERAL (SELECT m.body, m.sender_contact_id FROM public.member_chat_messages m WHERE m.chat_id = c.id ORDER BY m.created_at DESC, m.id DESC LIMIT 1) lm ON true
    WHERE c.sub_account_id = p_sub_account_id AND (c.contact_a = p_me OR c.contact_b = p_me)
    ORDER BY c.last_message_at DESC LIMIT 100) x;
  RETURN jsonb_build_object('enabled', true, 'chats', v);
END; $$;
--> statement-breakpoint

-- One conversation with another member (the last 200 messages, oldest first); opening it marks it read.
CREATE FUNCTION app.student_chat(p_sub_account_id uuid, p_me uuid, p_other uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE c record; v_msgs jsonb;
BEGIN
  IF NOT app.student_has_access(p_sub_account_id, p_me) OR NOT app.member_chat_on(p_sub_account_id) OR p_me = p_other THEN RETURN NULL; END IF;
  -- Someone the member can't see in the portal (and never talked to) doesn't exist for them.
  SELECT * INTO c FROM public.member_chats WHERE sub_account_id = p_sub_account_id AND contact_a = least(p_me, p_other) AND contact_b = greatest(p_me, p_other);
  IF NOT FOUND AND NOT app.student_has_access(p_sub_account_id, p_other) THEN RETURN NULL; END IF;
  IF c.id IS NOT NULL THEN
    IF c.contact_a = p_me THEN UPDATE public.member_chats SET a_read_at = now() WHERE id = c.id;
    ELSE UPDATE public.member_chats SET b_read_at = now() WHERE id = c.id; END IF;
    SELECT coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'body', m.body, 'at', m.created_at, 'mine', m.sender_contact_id = p_me) ORDER BY m.created_at, m.id), '[]'::jsonb)
    INTO v_msgs FROM (SELECT * FROM public.member_chat_messages WHERE chat_id = c.id ORDER BY created_at DESC, id DESC LIMIT 200) m;
  END IF;
  RETURN jsonb_build_object(
    'other', jsonb_build_object('contact_id', p_other, 'name', app.member_display_name(p_other)),
    'can_send', app.member_can_chat(p_sub_account_id, p_me, p_other),
    'blocked_by_me', EXISTS (SELECT 1 FROM public.member_blocks WHERE contact_id = p_me AND blocked_contact_id = p_other),
    'blocked_me', EXISTS (SELECT 1 FROM public.member_blocks WHERE contact_id = p_other AND blocked_contact_id = p_me),
    'messages', coalesce(v_msgs, '[]'::jsonb));
END; $$;
--> statement-breakpoint

-- Sends a message (starting the conversation if needed). Returns the message id.
CREATE FUNCTION app.student_send_chat(p_sub_account_id uuid, p_me uuid, p_other uuid, p_body text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_body text := trim(coalesce(p_body, '')); c record; v_agency uuid; v_id uuid;
BEGIN
  IF v_body = '' THEN RAISE EXCEPTION 'write a message first' USING ERRCODE = '22023'; END IF;
  IF char_length(v_body) > 2000 THEN RAISE EXCEPTION 'messages can be up to 2000 characters' USING ERRCODE = '22023'; END IF;
  IF NOT app.member_can_chat(p_sub_account_id, p_me, p_other) THEN RAISE EXCEPTION 'you can''t message this member' USING ERRCODE = '42501'; END IF;
  IF (SELECT count(*) FROM public.member_chat_messages WHERE sender_contact_id = p_me AND created_at > now() - interval '10 minutes') >= 30 THEN
    RAISE EXCEPTION 'you''re sending messages too fast, please wait a few minutes' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO c FROM public.member_chats WHERE sub_account_id = p_sub_account_id AND contact_a = least(p_me, p_other) AND contact_b = greatest(p_me, p_other) FOR UPDATE;
  IF NOT FOUND THEN
    IF (SELECT count(*) FROM public.member_chats WHERE sub_account_id = p_sub_account_id AND created_at > now() - interval '1 day'
          AND (SELECT m.sender_contact_id FROM public.member_chat_messages m WHERE m.chat_id = member_chats.id ORDER BY m.created_at, m.id LIMIT 1) = p_me) >= 20 THEN
      RAISE EXCEPTION 'you''ve started a lot of new conversations today, please try again tomorrow' USING ERRCODE = '22023';
    END IF;
    SELECT agency_id INTO v_agency FROM public.sub_accounts WHERE id = p_sub_account_id;
    INSERT INTO public.member_chats (agency_id, sub_account_id, contact_a, contact_b)
    VALUES (v_agency, p_sub_account_id, least(p_me, p_other), greatest(p_me, p_other))
    ON CONFLICT (contact_a, contact_b) DO NOTHING;
    SELECT * INTO c FROM public.member_chats WHERE contact_a = least(p_me, p_other) AND contact_b = greatest(p_me, p_other) FOR UPDATE;
  END IF;
  INSERT INTO public.member_chat_messages (agency_id, sub_account_id, chat_id, sender_contact_id, body)
  VALUES (c.agency_id, c.sub_account_id, c.id, p_me, v_body) RETURNING id INTO v_id;
  UPDATE public.member_chats SET last_message_at = now(),
    a_read_at = CASE WHEN contact_a = p_me THEN now() ELSE a_read_at END,
    b_read_at = CASE WHEN contact_b = p_me THEN now() ELSE b_read_at END
  WHERE id = c.id;
  RETURN v_id;
END; $$;
--> statement-breakpoint

-- Blocks (p_on) or unblocks another member. Blocking works even with chat off, so it sticks if it's turned on again.
CREATE FUNCTION app.student_block_member(p_sub_account_id uuid, p_me uuid, p_other uuid, p_on boolean) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_me = p_other OR NOT app.student_has_access(p_sub_account_id, p_me) THEN RETURN false; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.contacts WHERE id = p_other AND sub_account_id = p_sub_account_id) THEN RETURN false; END IF;
  IF p_on THEN
    INSERT INTO public.member_blocks (agency_id, sub_account_id, contact_id, blocked_contact_id)
    SELECT s.agency_id, s.id, p_me, p_other FROM public.sub_accounts s WHERE s.id = p_sub_account_id
    ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM public.member_blocks WHERE contact_id = p_me AND blocked_contact_id = p_other;
  END IF;
  RETURN true;
END; $$;
--> statement-breakpoint

-- After a message: whether to email the other member about it, and to whom. Not while they're reading the
-- conversation (opened in the last 10 minutes), at most once per conversation every 6 hours, and only to members
-- with an email who haven't unsubscribed or turned reply emails off. The email never carries the message itself,
-- because it's recorded in the team's conversation with the contact.
CREATE FUNCTION app.member_chat_notice(p_message_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE m record; c record; v_to uuid; v_read timestamptz; v_emailed timestamptz; k record;
BEGIN
  SELECT * INTO m FROM public.member_chat_messages WHERE id = p_message_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO c FROM public.member_chats WHERE id = m.chat_id FOR UPDATE;
  IF c.contact_a = m.sender_contact_id THEN v_to := c.contact_b; v_read := c.b_read_at; v_emailed := c.b_emailed_at;
  ELSE v_to := c.contact_a; v_read := c.a_read_at; v_emailed := c.a_emailed_at; END IF;
  IF v_read > now() - interval '10 minutes' OR v_emailed > now() - interval '6 hours' THEN RETURN NULL; END IF;
  SELECT id, email INTO k FROM public.contacts WHERE id = v_to AND email IS NOT NULL AND unsubscribed_at IS NULL;
  IF NOT FOUND OR NOT app.student_has_access(c.sub_account_id, v_to) THEN RETURN NULL; END IF;
  IF EXISTS (SELECT 1 FROM public.member_profiles mp WHERE mp.contact_id = v_to AND NOT mp.notify_replies) THEN RETURN NULL; END IF;
  IF c.contact_a = v_to THEN UPDATE public.member_chats SET a_emailed_at = now() WHERE id = c.id;
  ELSE UPDATE public.member_chats SET b_emailed_at = now() WHERE id = c.id; END IF;
  RETURN jsonb_build_object('sub_account_id', c.sub_account_id, 'contact_id', v_to, 'email', k.email, 'from_contact_id', m.sender_contact_id,
    'by', app.member_display_name(m.sender_contact_id), 'business', (SELECT name FROM public.sub_accounts WHERE id = c.sub_account_id));
END; $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.member_chat_on(uuid), app.member_can_chat(uuid, uuid, uuid), app.student_chat_unread(uuid, uuid),
  app.student_chats(uuid, uuid), app.student_chat(uuid, uuid, uuid), app.student_send_chat(uuid, uuid, uuid, text),
  app.student_block_member(uuid, uuid, uuid, boolean), app.member_chat_notice(uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.student_chat_unread(uuid, uuid), app.student_chats(uuid, uuid), app.student_chat(uuid, uuid, uuid),
  app.student_send_chat(uuid, uuid, uuid, text), app.student_block_member(uuid, uuid, uuid, boolean), app.member_chat_notice(uuid) TO app_service;
