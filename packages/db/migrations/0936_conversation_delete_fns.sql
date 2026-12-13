-- "Delete message" and "Delete conversation" in Conversations (docs/CONVERSATIONS.md "Deleting messages and
-- conversations"). They remove rows from the app only: no provider (email, WhatsApp, Facebook, Instagram) is called.
-- Allowed to people with "Send messages" (admins have it) who can see the conversation. The `audit` triggers on
-- messages and conversations log each delete with the person; these functions add what was deleted (the contact's name,
-- the channel, how many messages) to that audit row so the activity log can say it.

CREATE FUNCTION app.delete_conversation_message(p_message_id uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  m record;
  v_name text;
  v_last record;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'not signed in' USING ERRCODE = '42501'; END IF;
  SELECT x.id, x.sub_account_id, x.conversation_id, x.channel, x.direction, x.created_at, c.contact_id
    INTO m
    FROM public.messages x JOIN public.conversations c ON c.id = x.conversation_id
   WHERE x.id = p_message_id;
  IF NOT FOUND THEN RETURN false; END IF;
  IF NOT (app.can(m.sub_account_id, 'conversations.send') AND app.conversation_in_scope(m.conversation_id)) THEN
    RAISE EXCEPTION 'Deleting messages needs "Send messages" in this account.' USING ERRCODE = '42501';
  END IF;
  SELECT coalesce(nullif(btrim(concat_ws(' ', ct.first_name, ct.last_name)), ''), ct.email, ct.phone) INTO v_name
    FROM public.contacts ct WHERE ct.id = m.contact_id;

  DELETE FROM public.messages WHERE id = m.id;
  UPDATE public.audit_log a SET metadata = a.metadata || jsonb_strip_nulls(jsonb_build_object(
      'label', CASE m.direction WHEN 'note' THEN 'Note' WHEN 'inbound' THEN 'Message from ' ELSE 'Message to ' END
        || CASE WHEN m.direction = 'note' THEN coalesce(' on ' || v_name, '') ELSE coalesce(v_name, 'a contact') END,
      'contact_id', m.contact_id, 'conversation_id', m.conversation_id, 'channel', m.channel, 'direction', m.direction,
      'sent_at', m.created_at))
   WHERE a.entity_type = 'messages' AND a.entity_id = m.id AND a.action = 'delete';

  -- The list shows the latest message that's left; an inbound count can't exceed what's left.
  SELECT x.created_at, x.subject, x.body INTO v_last FROM public.messages x
   WHERE x.conversation_id = m.conversation_id AND x.status <> 'scheduled' ORDER BY x.created_at DESC LIMIT 1;
  UPDATE public.conversations c SET
    last_message_at = coalesce(v_last.created_at, c.created_at),
    last_message_preview = CASE WHEN v_last.body IS NULL THEN NULL
      ELSE left(regexp_replace(coalesce(v_last.subject || ': ', '') || v_last.body, '\s+', ' ', 'g'), 140) END,
    unread_count = least(c.unread_count, (SELECT count(*) FROM public.messages x WHERE x.conversation_id = c.id AND x.direction = 'inbound'))
  WHERE c.id = m.conversation_id;
  RETURN true;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.delete_conversation_message(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.delete_conversation_message(uuid) TO authenticated;
--> statement-breakpoint

-- Deletes up to 200 conversations with all their messages; the contacts and the rest of their history stay. A later
-- message from the contact starts a new conversation as usual. Returns how many were deleted (ones the person can't see
-- or doesn't have "Send messages" for are skipped, or refused when none are allowed).
CREATE FUNCTION app.delete_conversations(p_sub_account_id uuid, p_ids uuid[]) RETURNS integer
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  c record;
  v_n integer := 0;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'not signed in' USING ERRCODE = '42501'; END IF;
  IF NOT app.can(p_sub_account_id, 'conversations.send') THEN
    RAISE EXCEPTION 'Deleting conversations needs "Send messages" in this account.' USING ERRCODE = '42501';
  END IF;
  IF coalesce(array_length(p_ids, 1), 0) > 200 THEN RAISE EXCEPTION 'Pick up to 200 conversations at a time.' USING ERRCODE = '22023'; END IF;
  FOR c IN
    SELECT v.id, v.contact_id,
      coalesce(nullif(btrim(concat_ws(' ', ct.first_name, ct.last_name)), ''), ct.email, ct.phone) AS name,
      (SELECT count(*) FROM public.messages x WHERE x.conversation_id = v.id) AS n
      FROM public.conversations v JOIN public.contacts ct ON ct.id = v.contact_id
     WHERE v.sub_account_id = p_sub_account_id AND v.id = ANY (p_ids)
  LOOP
    CONTINUE WHEN NOT app.conversation_in_scope(c.id);
    DELETE FROM public.conversations WHERE id = c.id;
    UPDATE public.audit_log a SET metadata = a.metadata || jsonb_strip_nulls(jsonb_build_object(
        'label', 'Conversation with ' || coalesce(c.name, 'a contact'), 'contact_id', c.contact_id, 'messages', c.n))
     WHERE a.entity_type = 'conversations' AND a.entity_id = c.id AND a.action = 'delete';
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.delete_conversations(uuid, uuid[]) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.delete_conversations(uuid, uuid[]) TO authenticated;
--> statement-breakpoint

-- Direct deletes by people (outside these functions) also need "Send messages" from now on; until now anyone with the
-- Conversations module could delete a conversation row. Deleting a contact still removes theirs (cascades skip RLS).
CREATE POLICY conversations_delete_send ON public.conversations AS RESTRICTIVE FOR DELETE TO authenticated
  USING (app.can(sub_account_id, 'conversations.send'));
