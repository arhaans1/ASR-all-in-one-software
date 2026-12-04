-- Two-way email in Conversations: the sync also reads the connected mailbox's Sent folder (read-only),
-- so replies the client sends from Gmail / Outlook itself show in the contact's thread, marked
-- "sent from mailbox" (messages.origin = 'mailbox').

-- One email from the mailbox's Sent folder. It goes to the contact it was sent to (To, then Cc; when
-- several recipients are contacts, the one whose thread it replies to by In-Reply-To / References wins).
-- Unknown recipients are skipped (no contacts are created from sent mail). Stored once per mailbox, and
-- skipped when the app sent it itself (the app stores the Message-ID it set as the provider id).
CREATE FUNCTION app.record_mailbox_sent_email(p_channel_id uuid, p_recipients text[], p_subject text, p_body text,
  p_message_id text, p_refs text[], p_attachments jsonb)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  ch record;
  v_mid text := left(trim(coalesce(p_message_id, '')), 250);
  v_key text;
  v_recipients text[];
  v_refs text[];
  v_conv uuid;
  v_contact uuid;
  v_id uuid;
BEGIN
  SELECT * INTO ch FROM public.messaging_channels WHERE id = p_channel_id AND kind = 'imap';
  IF NOT FOUND OR v_mid = '' THEN RETURN NULL; END IF;
  v_key := left(p_channel_id::text || ':' || v_mid, 300);
  IF EXISTS (SELECT 1 FROM public.messages m WHERE m.channel = 'email'
    AND (m.provider_message_id = v_key OR (m.provider_message_id = v_mid AND m.sub_account_id = ch.sub_account_id))) THEN
    RETURN NULL;
  END IF;

  v_recipients := ARRAY(SELECT DISTINCT lower(trim(r)) FROM unnest(coalesce(p_recipients, '{}')) r WHERE trim(r) <> '' AND lower(trim(r)) <> lower(ch.address));
  v_refs := ARRAY(SELECT left(trim(r), 250) FROM unnest(coalesce(p_refs, '{}')) r WHERE trim(r) <> '' LIMIT 50);

  -- The thread it replies to, if that thread's contact is one of the recipients.
  SELECT m.conversation_id INTO v_conv
  FROM public.messages m
  JOIN public.conversations cv ON cv.id = m.conversation_id
  JOIN public.contacts c ON c.id = cv.contact_id
  WHERE m.channel = 'email' AND m.sub_account_id = ch.sub_account_id
    AND m.provider_message_id IN (SELECT r FROM unnest(v_refs) r UNION ALL SELECT left(p_channel_id::text || ':' || r, 300) FROM unnest(v_refs) r)
    AND lower(c.email) = ANY (v_recipients)
  ORDER BY m.created_at DESC
  LIMIT 1;

  IF v_conv IS NULL THEN
    SELECT c.id INTO v_contact
    FROM unnest(coalesce(p_recipients, '{}')) WITH ORDINALITY AS t(addr, n)
    JOIN public.contacts c ON c.sub_account_id = ch.sub_account_id AND lower(c.email) = lower(trim(t.addr))
    WHERE lower(trim(t.addr)) = ANY (v_recipients)
    ORDER BY t.n
    LIMIT 1;
    IF v_contact IS NULL THEN RETURN NULL; END IF;
    INSERT INTO public.conversations (agency_id, sub_account_id, contact_id) VALUES (ch.agency_id, ch.sub_account_id, v_contact)
    ON CONFLICT (contact_id) DO UPDATE SET status = public.conversations.status
    RETURNING id INTO v_conv;
  END IF;

  INSERT INTO public.messages (agency_id, sub_account_id, conversation_id, direction, channel, subject, body, status, provider_message_id, attachments, origin)
  VALUES (ch.agency_id, ch.sub_account_id, v_conv, 'outbound', 'email', left(p_subject, 200), left(coalesce(p_body, ''), 10000), 'sent', v_key, coalesce(p_attachments, '[]'::jsonb), 'mailbox')
  ON CONFLICT (channel, provider_message_id) DO NOTHING
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
--> statement-breakpoint

-- Where the Sent-folder sync got to: the folder's path (found once) and its UID position.
CREATE FUNCTION app.set_imap_sent_state(p_channel_id uuid, p_path text, p_uid_validity text, p_last_uid bigint) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.messaging_channels SET
    settings = settings || jsonb_build_object('sentPath', left(p_path, 200), 'sentUidValidity', p_uid_validity, 'sentLastUid', p_last_uid)
  WHERE id = p_channel_id AND kind = 'imap';
$$;
--> statement-breakpoint

-- Files of a just-stored sent email: saved to Storage only after the email was stored (copies of emails
-- the app sent itself are skipped first, so their files aren't uploaded again). Files that weren't saved
-- are listed by name in the body.
CREATE FUNCTION app.set_mailbox_message_files(p_message_id uuid, p_attachments jsonb, p_notes text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.messages SET
    attachments = coalesce(p_attachments, '[]'::jsonb),
    body = left(concat_ws(E'\n\n', nullif(body, ''), nullif(p_notes, '')), 10000)
  WHERE id = p_message_id AND origin = 'mailbox' AND attachments = '[]'::jsonb;
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.record_mailbox_sent_email(uuid, text[], text, text, text, text[], jsonb), app.set_imap_sent_state(uuid, text, text, bigint), app.set_mailbox_message_files(uuid, jsonb, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.record_mailbox_sent_email(uuid, text[], text, text, text, text[], jsonb), app.set_imap_sent_state(uuid, text, text, bigint), app.set_mailbox_message_files(uuid, jsonb, text) TO app_service;
