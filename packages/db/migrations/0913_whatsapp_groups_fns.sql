-- WhatsApp (QR) groups (docs/CONVERSATIONS.md "WhatsApp groups"): a group the linked number is in can be turned on as a
-- contact (contacts.wa_group_jid, sent from contacts.wa_group_channel_id). Messages to it go only from that number;
-- members' messages come into its conversation and start "WhatsApp group message" automations.
-- - on_inbound_message is 0336's, except for group contacts (no "replied" exits, no "Customer replied").
-- - on_message_conversation_ai is 0353's, except that AI replies never answer in a group.

-- A message posted in a group: kept only when the group is on for this number. The text starts with who wrote it.
CREATE FUNCTION app.wa_group_inbound(p_channel_id uuid, p_group_jid text, p_from text, p_name text, p_body text, p_provider_message_id text)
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
--> statement-breakpoint

-- The group a contact is (when it's turned on): its id on WhatsApp and the number in it.
CREATE FUNCTION app.contact_wa_group(p_contact_id uuid) RETURNS TABLE(jid text, channel_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.wa_group_jid, c.wa_group_channel_id FROM public.contacts c WHERE c.id = p_contact_id AND c.wa_group_jid IS NOT NULL;
$$;
--> statement-breakpoint

-- The group a WhatsApp (QR) message goes to, and the only number that may send it (null when the group is off).
CREATE FUNCTION app.wa_group_target(p_message_id uuid) RETURNS TABLE(jid text, channel_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.wa_group_jid, c.wa_group_channel_id
  FROM public.messages m
  JOIN public.conversations v ON v.id = m.conversation_id
  JOIN public.contacts c ON c.id = v.contact_id
  WHERE m.id = p_message_id AND c.wa_group_jid IS NOT NULL;
$$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.on_inbound_message() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_contact uuid; v_group boolean;
BEGIN
  IF NEW.direction = 'inbound' THEN
    IF NEW.channel IN ('facebook', 'instagram') AND NEW.social ->> 'kind' = 'comment' THEN RETURN NULL; END IF;
    SELECT v.contact_id, c.wa_group_jid IS NOT NULL INTO v_contact, v_group
    FROM public.conversations v JOIN public.contacts c ON c.id = v.contact_id WHERE v.id = NEW.conversation_id;
    IF v_contact IS NOT NULL AND v_group THEN
      -- Someone wrote in a WhatsApp group: its own trigger (a group's sequence isn't stopped by members chatting).
      PERFORM app.enroll_contact(NEW.sub_account_id, v_contact, 'whatsapp_group_message', 'whatsapp:' || left(coalesce(NEW.body, ''), 4000), NULL);
    ELSIF v_contact IS NOT NULL THEN
      PERFORM app.exit_workflows(NEW.sub_account_id, v_contact, 'replied', NULL);
      IF NEW.channel IN ('email', 'whatsapp', 'whatsapp_qr') THEN
        PERFORM app.enroll_contact(NEW.sub_account_id, v_contact, 'customer_replied',
          CASE WHEN NEW.channel = 'email' THEN 'email' ELSE 'whatsapp' END || ':' || left(coalesce(NEW.body, ''), 4000), NULL);
      END IF;
    END IF;
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.on_message_conversation_ai() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.direction = 'inbound' THEN
    UPDATE public.conversations c SET ai_pending_at = now()
    WHERE c.id = NEW.conversation_id AND c.ai_status IS DISTINCT FROM 'off' AND c.ai_status IS DISTINCT FROM 'handed_off'
      AND EXISTS (SELECT 1 FROM public.conversation_ai s WHERE s.sub_account_id = NEW.sub_account_id AND s.enabled AND NEW.channel = ANY (s.channels))
      AND NOT EXISTS (SELECT 1 FROM public.contacts ct WHERE ct.id = c.contact_id AND ct.wa_group_jid IS NOT NULL)
      AND app.feature_state(NEW.sub_account_id, 'conversations') = 'enabled';
  ELSIF NEW.sent_by IS NOT NULL THEN
    UPDATE public.conversations c SET ai_status = 'off', ai_pending_at = NULL
    WHERE c.id = NEW.conversation_id AND (c.ai_status = 'active' OR c.ai_pending_at IS NOT NULL);
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.wa_group_inbound(uuid, text, text, text, text, text), app.contact_wa_group(uuid), app.wa_group_target(uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.wa_group_inbound(uuid, text, text, text, text, text), app.contact_wa_group(uuid), app.wa_group_target(uuid) TO app_service;
