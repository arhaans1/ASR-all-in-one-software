-- "Block messages from this contact" (docs/CONVERSATIONS.md "Blocking a contact"). While a contact is blocked, their
-- inbound messages are dropped where every channel stores them (WhatsApp Cloud and QR, groups, email by SES and by
-- mailbox, website chat, Facebook and Instagram DMs, story replies and comments): no message row, so no unread count,
-- no push, no "Customer replied" or other automation, no AI reply and no forwarded copy. The record functions treat
-- the dropped row like a duplicate (they get no id back). Nothing is sent to the contact and nothing changes at Meta.

-- Inbound messages from a blocked contact are not stored.
CREATE FUNCTION app.drop_blocked_inbound() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.conversations c JOIN public.contacts k ON k.id = c.contact_id
    WHERE c.id = NEW.conversation_id AND k.messages_blocked_at IS NOT NULL
  ) THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.drop_blocked_inbound() FROM public;
--> statement-breakpoint
CREATE TRIGGER drop_blocked_inbound BEFORE INSERT ON public.messages
FOR EACH ROW WHEN (NEW.direction = 'inbound') EXECUTE FUNCTION app.drop_blocked_inbound();
--> statement-breakpoint

-- Facebook and Instagram comments are stored before their message: a blocked contact's comment isn't either, so
-- app.social_record_inbound stops there (as for a duplicate) and starts no comment automations.
CREATE FUNCTION app.drop_blocked_comment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.contacts k WHERE k.id = NEW.contact_id AND k.messages_blocked_at IS NOT NULL) THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.drop_blocked_comment() FROM public;
--> statement-breakpoint
CREATE TRIGGER drop_blocked_comment BEFORE INSERT ON public.social_comments
FOR EACH ROW EXECUTE FUNCTION app.drop_blocked_comment();
--> statement-breakpoint

-- Block or unblock (people with "Send messages" who can see the contact). Blocking also clears the conversation's
-- unread count and any AI reply waiting to be written. Returns whether anything changed. A note on the contact says
-- who did it (the audit log has the column change too).
CREATE FUNCTION app.set_contact_messages_blocked(p_contact_id uuid, p_blocked boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE c record;
BEGIN
  SELECT k.id, k.agency_id, k.sub_account_id, k.team_user_id, k.messages_blocked_at INTO c FROM public.contacts k WHERE k.id = p_contact_id;
  IF auth.uid() IS NULL OR c.id IS NULL OR NOT app.can(c.sub_account_id, 'conversations.send')
     OR NOT app.contact_in_scope(c.sub_account_id, c.id) THEN
    RAISE EXCEPTION 'Blocking a contact needs "Send messages" in this account.' USING ERRCODE = '42501';
  END IF;
  IF coalesce(p_blocked, false) THEN
    IF c.messages_blocked_at IS NOT NULL THEN RETURN false; END IF;
    IF c.team_user_id IS NOT NULL THEN
      RAISE EXCEPTION 'This is someone on your team, so their messages can''t be blocked.' USING ERRCODE = '22023';
    END IF;
    UPDATE public.contacts SET messages_blocked_at = now(), messages_blocked_by = auth.uid() WHERE id = c.id;
    UPDATE public.conversations SET unread_count = 0, ai_pending_at = NULL WHERE contact_id = c.id;
    INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body, author_user_id)
    VALUES (c.agency_id, c.sub_account_id, c.id,
      'Blocked messages from this contact: new WhatsApp, email, chat, Facebook and Instagram messages from them are dropped (not shown in Conversations, no notifications or automations). Nothing was sent to them.',
      auth.uid());
  ELSE
    IF c.messages_blocked_at IS NULL THEN RETURN false; END IF;
    UPDATE public.contacts SET messages_blocked_at = NULL, messages_blocked_by = NULL WHERE id = c.id;
    INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body, author_user_id)
    VALUES (c.agency_id, c.sub_account_id, c.id,
      'Unblocked messages from this contact. Messages they sent while blocked weren''t kept.', auth.uid());
  END IF;
  RETURN true;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.set_contact_messages_blocked(uuid, boolean) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.set_contact_messages_blocked(uuid, boolean) TO authenticated;

--> statement-breakpoint

-- WhatsApp: a blocked contact's message must not change their conversation either (review on #609). Same bodies as
-- 0264 / 0913 with one early return after the contact is found. CREATE OR REPLACE keeps the grants (app_service only).
CREATE OR REPLACE FUNCTION app.record_inbound_message(p_channel_id uuid, p_from text, p_name text, p_body text, p_provider_message_id text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  ch record;
  v_digits text := regexp_replace(coalesce(p_from, ''), '\D', '', 'g');
  v_contact uuid;
  v_conv uuid;
  v_id uuid;
  v_qr uuid;
  v_owner uuid;
BEGIN
  SELECT * INTO ch FROM public.messaging_channels WHERE id = p_channel_id;
  IF NOT FOUND OR length(v_digits) < 7 THEN RETURN NULL; END IF;
  IF EXISTS (SELECT 1 FROM public.messages m WHERE m.channel = ch.kind AND m.provider_message_id = p_provider_message_id) THEN RETURN NULL; END IF;

  SELECT c.id INTO v_contact FROM public.contacts c
  WHERE c.sub_account_id = ch.sub_account_id AND regexp_replace(coalesce(c.phone, ''), '\D', '', 'g') = v_digits
  ORDER BY c.created_at LIMIT 1;
  IF v_contact IS NULL THEN
    v_contact := app.upsert_public_contact(ch.agency_id, ch.sub_account_id,
      jsonb_build_object('phone', '+' || v_digits, 'first_name', split_part(coalesce(p_name, ''), ' ', 1),
        'last_name', nullif(substr(coalesce(p_name, ''), length(split_part(coalesce(p_name, ''), ' ', 1)) + 2), '')),
      '{}', 'WhatsApp');
  END IF;
  -- Blocked (0935): stop before the conversation is touched (channel, assignee); the trigger stays as the backstop.
  IF EXISTS (SELECT 1 FROM public.contacts k WHERE k.id = v_contact AND k.messages_blocked_at IS NOT NULL) THEN RETURN NULL; END IF;

  IF ch.kind = 'whatsapp_qr' THEN
    v_qr := ch.id;
    IF ch.owner_user_id IS NOT NULL AND app.can_host_for(ch.sub_account_id, ch.owner_user_id) THEN v_owner := ch.owner_user_id; END IF;
  END IF;
  INSERT INTO public.conversations (agency_id, sub_account_id, contact_id, whatsapp_qr_channel_id, assigned_user_id)
  VALUES (ch.agency_id, ch.sub_account_id, v_contact, v_qr, v_owner)
  ON CONFLICT (contact_id) DO UPDATE SET
    status = public.conversations.status,
    whatsapp_qr_channel_id = coalesce(excluded.whatsapp_qr_channel_id, public.conversations.whatsapp_qr_channel_id),
    assigned_user_id = coalesce(excluded.assigned_user_id, public.conversations.assigned_user_id)
  RETURNING id INTO v_conv;
  INSERT INTO public.messages (agency_id, sub_account_id, conversation_id, direction, channel, body, status, provider_message_id, messaging_channel_id)
  VALUES (ch.agency_id, ch.sub_account_id, v_conv, 'inbound', ch.kind, left(coalesce(p_body, ''), 10000), 'received', left(p_provider_message_id, 300), ch.id)
  ON CONFLICT (channel, provider_message_id) DO NOTHING
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.wa_group_inbound(p_channel_id uuid, p_group_jid text, p_from text, p_name text, p_body text, p_provider_message_id text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  ch record;
  v_contact uuid;
  v_conv uuid;
  v_id uuid;
  v_digits text := regexp_replace(coalesce(p_from, ''), '\D', '', 'g');
  v_who text;
BEGIN
  SELECT * INTO ch FROM public.messaging_channels WHERE id = p_channel_id AND kind = 'whatsapp_qr';
  IF NOT FOUND OR coalesce(p_provider_message_id, '') = '' THEN RETURN NULL; END IF;
  SELECT c.id INTO v_contact FROM public.contacts c
  WHERE c.sub_account_id = ch.sub_account_id AND c.wa_group_jid = p_group_jid AND c.wa_group_channel_id = ch.id;
  IF v_contact IS NULL THEN RETURN NULL; END IF;
  -- Blocked (0935): stop before the conversation is touched (channel, assignee); the trigger stays as the backstop.
  IF EXISTS (SELECT 1 FROM public.contacts k WHERE k.id = v_contact AND k.messages_blocked_at IS NOT NULL) THEN RETURN NULL; END IF;
  IF EXISTS (SELECT 1 FROM public.messages m WHERE m.channel = 'whatsapp_qr' AND m.provider_message_id = p_provider_message_id) THEN RETURN NULL; END IF;

  v_who := nullif(trim(left(coalesce(p_name, ''), 80)), '');
  IF length(v_digits) BETWEEN 7 AND 15 THEN
    v_who := coalesce(v_who || ' (+' || v_digits || ')', '+' || v_digits);
  END IF;
  INSERT INTO public.conversations (agency_id, sub_account_id, contact_id, whatsapp_qr_channel_id)
  VALUES (ch.agency_id, ch.sub_account_id, v_contact, ch.id)
  ON CONFLICT (contact_id) DO UPDATE SET status = public.conversations.status, whatsapp_qr_channel_id = excluded.whatsapp_qr_channel_id
  RETURNING id INTO v_conv;
  INSERT INTO public.messages (agency_id, sub_account_id, conversation_id, direction, channel, body, status, provider_message_id, messaging_channel_id)
  VALUES (ch.agency_id, ch.sub_account_id, v_conv, 'inbound', 'whatsapp_qr',
    left(coalesce(v_who || ': ', '') || coalesce(p_body, ''), 10000), 'received', left(p_provider_message_id, 300), ch.id)
  ON CONFLICT (channel, provider_message_id) DO NOTHING
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
