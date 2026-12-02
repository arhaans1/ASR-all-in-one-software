-- Inbound email from the client's own mailbox (IMAP), synced by the server.

-- Mailboxes due for a sync (not synced in the last 2 minutes), oldest first.
CREATE FUNCTION app.imap_channels_due(p_limit int)
RETURNS TABLE (id uuid, sub_account_id uuid, address text, settings jsonb, encrypted_secret text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT m.id, m.sub_account_id, m.address, m.settings, m.encrypted_secret FROM public.messaging_channels m
  WHERE m.kind = 'imap' AND coalesce((m.settings ->> 'lastSyncAt')::timestamptz, '-infinity') < now() - interval '2 minutes'
  ORDER BY (m.settings ->> 'lastSyncAt')::timestamptz NULLS FIRST
  LIMIT least(greatest(p_limit, 1), 20);
$$;
--> statement-breakpoint
-- Where the sync got to (and the last problem, shown on the Channels page).
CREATE FUNCTION app.set_imap_state(p_channel_id uuid, p_uid_validity text, p_last_uid bigint, p_error text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.messaging_channels SET
    settings = settings || jsonb_build_object('uidValidity', p_uid_validity, 'lastUid', p_last_uid, 'lastSyncAt', now()),
    last_error = left(p_error, 500)
  WHERE id = p_channel_id AND kind = 'imap';
$$;
--> statement-breakpoint
-- One incoming email: matched to the contact with that address (or a new contact when the mailbox
-- allows it), added to their thread once (p_provider_message_id is unique per mailbox).
CREATE FUNCTION app.record_inbound_email(p_channel_id uuid, p_from text, p_name text, p_subject text, p_body text, p_provider_message_id text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  ch record;
  v_email text := lower(trim(coalesce(p_from, '')));
  v_contact uuid;
  v_conv uuid;
  v_id uuid;
BEGIN
  SELECT * INTO ch FROM public.messaging_channels WHERE id = p_channel_id AND kind = 'imap';
  IF NOT FOUND OR v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN RETURN NULL; END IF;
  IF EXISTS (SELECT 1 FROM public.messages m WHERE m.channel = 'email' AND m.provider_message_id = left(p_provider_message_id, 300)) THEN RETURN NULL; END IF;

  SELECT c.id INTO v_contact FROM public.contacts c WHERE c.sub_account_id = ch.sub_account_id AND lower(c.email) = v_email;
  IF v_contact IS NULL THEN
    IF coalesce((ch.settings ->> 'createContacts')::boolean, false) IS NOT TRUE THEN RETURN NULL; END IF;
    v_contact := app.upsert_public_contact(ch.agency_id, ch.sub_account_id,
      jsonb_build_object('email', v_email, 'first_name', split_part(coalesce(p_name, ''), ' ', 1),
        'last_name', nullif(substr(coalesce(p_name, ''), length(split_part(coalesce(p_name, ''), ' ', 1)) + 2), '')),
      '{}', 'Email');
  END IF;

  INSERT INTO public.conversations (agency_id, sub_account_id, contact_id) VALUES (ch.agency_id, ch.sub_account_id, v_contact)
  ON CONFLICT (contact_id) DO UPDATE SET status = public.conversations.status
  RETURNING id INTO v_conv;
  INSERT INTO public.messages (agency_id, sub_account_id, conversation_id, direction, channel, subject, body, status, provider_message_id)
  VALUES (ch.agency_id, ch.sub_account_id, v_conv, 'inbound', 'email', left(p_subject, 200), left(coalesce(p_body, ''), 10000), 'received', left(p_provider_message_id, 300))
  ON CONFLICT (channel, provider_message_id) DO NOTHING
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.imap_channels_due(int), app.set_imap_state(uuid, text, bigint, text), app.record_inbound_email(uuid, text, text, text, text, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.imap_channels_due(int), app.set_imap_state(uuid, text, bigint, text), app.record_inbound_email(uuid, text, text, text, text, text) TO app_service;
