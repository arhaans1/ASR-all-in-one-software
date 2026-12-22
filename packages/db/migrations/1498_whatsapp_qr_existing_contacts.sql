-- WhatsApp (QR): messages from people who aren't contacts are dropped by default (docs/CONVERSATIONS.md "Unknown
-- senders"), like the connected mailbox (0088) and email replies: no contact, no conversation, no message. Each number
-- can turn on settings.createContacts to add new people as before. The Cloud API (kind 'whatsapp') still adds them, and
-- WhatsApp groups (app.wa_group_inbound) are unchanged. Same body as 0935 otherwise; CREATE OR REPLACE keeps the grants
-- (app_service only).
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

  IF ch.kind = 'whatsapp_qr' THEN
    -- A person (not a group) with this number, however it was saved and whether or not they have an email: 9876543210
    -- is +919876543210. The same digits always give the same phone_key, so this covers both (and uses its index); an
    -- exact match wins.
    SELECT c.id INTO v_contact FROM public.contacts c
    WHERE c.sub_account_id = ch.sub_account_id AND c.wa_group_jid IS NULL AND c.phone IS NOT NULL
      AND app.phone_key(c.phone) = app.phone_key(v_digits)
    ORDER BY (regexp_replace(c.phone, '\D', '', 'g') = v_digits) DESC, c.created_at LIMIT 1;
    -- Unknown sender: dropped unless the number adds new people (off by default).
    IF v_contact IS NULL AND coalesce((ch.settings ->> 'createContacts')::boolean, false) IS NOT TRUE THEN RETURN NULL; END IF;
  ELSE
    SELECT c.id INTO v_contact FROM public.contacts c
    WHERE c.sub_account_id = ch.sub_account_id AND regexp_replace(coalesce(c.phone, ''), '\D', '', 'g') = v_digits
    ORDER BY c.created_at LIMIT 1;
  END IF;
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

-- The switch on a number's card: its owner or an admin (RLS lets only admins update channels). Merged into settings, so
-- the connection state the worker writes there (app.wa_qr_set_state) stays, and the other way round.
CREATE FUNCTION app.set_whatsapp_qr_create_contacts(p_channel_id uuid, p_on boolean) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE ch record;
BEGIN
  SELECT c.id, c.sub_account_id, c.owner_user_id INTO ch FROM public.messaging_channels c
  WHERE c.id = p_channel_id AND c.kind = 'whatsapp_qr';
  IF auth.uid() IS NULL OR ch.id IS NULL OR NOT coalesce(
    app.can_manage_sub_account(ch.sub_account_id)
    OR (ch.owner_user_id = auth.uid() AND app.can(ch.sub_account_id, 'conversations.send')), false) THEN
    RAISE EXCEPTION 'Only the number''s owner or an admin can change this.' USING ERRCODE = '42501';
  END IF;
  UPDATE public.messaging_channels c
  SET settings = coalesce(c.settings, '{}'::jsonb) || jsonb_build_object('createContacts', coalesce(p_on, false))
  WHERE c.id = ch.id;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.set_whatsapp_qr_create_contacts(uuid, boolean) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.set_whatsapp_qr_create_contacts(uuid, boolean) TO authenticated;
