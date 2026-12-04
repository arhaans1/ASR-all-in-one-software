-- Inbound email on Amazon SES (like GHL's LC Email): replies to built-in email reach Conversations with
-- no client mailbox. Built-in emails carry a Reply-To on the receiving domain (SES_INBOUND_DOMAIN) that
-- names the contact (or the account) and is signed by the server; SES receives the reply and posts it
-- to a signature-checked webhook, which stores it in the contact's conversation.

-- The client's admins choose whether replies come back this way, where a copy is forwarded, and whether
-- unknown senders become contacts.
GRANT UPDATE (inbound_replies, inbound_forward_to, inbound_create_contacts) ON public.email_settings TO authenticated;
--> statement-breakpoint

-- Where replies to a built-in email go (server only): the contact with the recipient's address (for a
-- reply address naming them) and whether the account brings replies back through SES receiving.
CREATE FUNCTION app.email_reply_target(p_sub_account_id uuid, p_to text) RETURNS TABLE (contact_id uuid, inbound_replies boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT
    (SELECT c.id FROM public.contacts c WHERE c.sub_account_id = p_sub_account_id AND lower(c.email) = lower(p_to) ORDER BY c.created_at LIMIT 1),
    coalesce((SELECT e.inbound_replies FROM public.email_settings e WHERE e.sub_account_id = p_sub_account_id), true);
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.email_reply_target(uuid, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.email_reply_target(uuid, text) TO app_service;
--> statement-breakpoint

-- One reply received by SES (server only, after the SNS signature and the signed reply address were
-- checked). A reply address naming a contact (p_sub_account_id null) puts it in that contact's thread
-- (nothing when the contact was deleted); the account address
-- threads by In-Reply-To / References (p_refs: Message-IDs, and SES message ids of built-in sends),
-- then matches the sender by email, then creates a contact when the account allows it. Stored once
-- (SNS can deliver twice). Returns the message, its account, and where to forward a copy (if set).
CREATE FUNCTION app.record_ses_inbound(p_sub_account_id uuid, p_contact_id uuid, p_from text, p_name text, p_subject text,
  p_body text, p_message_id text, p_refs text[])
RETURNS TABLE (message_id uuid, sub_account_id uuid, forward_to text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  s record;
  r public.email_settings;
  v_email text := lower(trim(coalesce(p_from, '')));
  v_key text;
  v_contact uuid;
  v_conv uuid;
  v_id uuid;
  v_sub uuid := p_sub_account_id;
BEGIN
  -- A contact's reply address names only the contact.
  IF p_contact_id IS NOT NULL THEN
    SELECT c.sub_account_id INTO v_sub FROM public.contacts c WHERE c.id = p_contact_id;
  END IF;
  SELECT * INTO s FROM public.sub_accounts WHERE id = v_sub;
  IF NOT FOUND OR trim(coalesce(p_message_id, '')) = '' THEN RETURN; END IF;
  r := app.ensure_email_settings(v_sub);
  v_key := left('ses:' || v_sub::text || ':' || trim(p_message_id), 300);
  IF EXISTS (SELECT 1 FROM public.messages m WHERE m.channel = 'email' AND m.provider_message_id = v_key) THEN RETURN; END IF;

  IF p_contact_id IS NOT NULL THEN
    v_contact := p_contact_id;
  ELSE
    SELECT m.conversation_id INTO v_conv
    FROM public.messages m
    WHERE m.channel = 'email' AND m.sub_account_id = v_sub AND m.direction = 'outbound'
      AND m.provider_message_id = ANY (ARRAY(SELECT left(trim(x), 300) FROM unnest(coalesce(p_refs, '{}')) x WHERE trim(x) <> '' LIMIT 100))
    ORDER BY m.created_at DESC
    LIMIT 1;
    IF v_conv IS NULL THEN
      IF v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN RETURN; END IF;
      SELECT c.id INTO v_contact FROM public.contacts c WHERE c.sub_account_id = v_sub AND lower(c.email) = v_email ORDER BY c.created_at LIMIT 1;
      IF v_contact IS NULL THEN
        IF NOT r.inbound_create_contacts THEN RETURN; END IF;
        v_contact := app.upsert_public_contact(s.agency_id, v_sub,
          jsonb_build_object('email', v_email, 'first_name', split_part(coalesce(p_name, ''), ' ', 1),
            'last_name', nullif(substr(coalesce(p_name, ''), length(split_part(coalesce(p_name, ''), ' ', 1)) + 2), '')),
          '{}', 'Email');
      END IF;
    END IF;
  END IF;

  IF v_conv IS NULL THEN
    INSERT INTO public.conversations (agency_id, sub_account_id, contact_id) VALUES (s.agency_id, v_sub, v_contact)
    ON CONFLICT (contact_id) DO UPDATE SET status = public.conversations.status
    RETURNING id INTO v_conv;
  END IF;
  INSERT INTO public.messages (agency_id, sub_account_id, conversation_id, direction, channel, subject, body, status, provider_message_id)
  VALUES (s.agency_id, v_sub, v_conv, 'inbound', 'email', left(p_subject, 200), left(coalesce(p_body, ''), 10000), 'received', v_key)
  ON CONFLICT (channel, provider_message_id) DO NOTHING
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN RETURN; END IF;
  RETURN QUERY SELECT v_id, v_sub, nullif(r.inbound_forward_to, '');
END;
$$;
--> statement-breakpoint

-- Files of a just-stored reply (saved to Storage only once the reply was stored, so a repeated SNS
-- delivery doesn't upload them again). Files that weren't saved are listed by name in the body.
CREATE FUNCTION app.set_ses_inbound_files(p_message_id uuid, p_attachments jsonb, p_notes text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.messages SET
    attachments = coalesce(p_attachments, '[]'::jsonb),
    body = left(concat_ws(E'\n\n', nullif(body, ''), nullif(p_notes, '')), 10000)
  WHERE id = p_message_id AND direction = 'inbound' AND provider_message_id LIKE 'ses:%' AND attachments = '[]'::jsonb;
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.record_ses_inbound(uuid, uuid, text, text, text, text, text, text[]), app.set_ses_inbound_files(uuid, jsonb, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.record_ses_inbound(uuid, uuid, text, text, text, text, text, text[]), app.set_ses_inbound_files(uuid, jsonb, text) TO app_service;
