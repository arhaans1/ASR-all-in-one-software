-- Files sent in Conversations: a private Storage bucket "attachments", one folder per sub-account
-- ("<sub_account_id>/<random>/<file name>"). People with the Conversations module of that
-- sub-account can upload and open its files; admins can delete them. Files are opened through
-- short-lived signed links only.

-- The sub-account a storage path belongs to (null if it doesn't start with one).
CREATE FUNCTION app.attachment_path_sub(p_name text) RETURNS uuid
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN split_part(p_name, '/', 1) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              THEN split_part(p_name, '/', 1)::uuid END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.attachment_path_sub(text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.attachment_path_sub(text) TO authenticated;
--> statement-breakpoint
-- A message's attachments must be a short list of files from its own sub-account's folder.
CREATE FUNCTION app.attachments_valid(p_sub_account_id uuid, p_attachments jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT jsonb_typeof(p_attachments) = 'array' AND jsonb_array_length(p_attachments) <= 10
    AND NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_attachments) a
      WHERE jsonb_typeof(a) <> 'object'
         OR coalesce(a ->> 'path', '') NOT LIKE p_sub_account_id::text || '/%'
         OR coalesce(a ->> 'path', '') LIKE '%..%'
         OR length(coalesce(a ->> 'name', '')) NOT BETWEEN 1 AND 200
         OR coalesce(a ->> 'size', '') !~ '^[0-9]{1,9}$'
    );
$$;
--> statement-breakpoint
-- Used by the check below, which runs as whoever inserts the message (not by visitors).
REVOKE ALL ON FUNCTION app.attachments_valid(uuid, jsonb) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.attachments_valid(uuid, jsonb) TO authenticated, app_service;
--> statement-breakpoint
ALTER TABLE public.messages ADD CONSTRAINT messages_attachments_check CHECK (app.attachments_valid(sub_account_id, attachments));
--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'storage' AND tablename = 'buckets') THEN
    RAISE NOTICE 'storage schema not present; skipping attachments bucket';
    RETURN;
  END IF;

  -- Private, 10 MB per file. No HTML/SVG/scripts (they could run in the browser when opened).
  INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  VALUES ('attachments', 'attachments', false, 10485760, ARRAY[
    'image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/heic',
    'application/pdf', 'text/plain', 'text/csv',
    'application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/zip', 'audio/mpeg', 'audio/ogg', 'video/mp4'])
  ON CONFLICT (id) DO NOTHING;

  CREATE POLICY attachments_select ON storage.objects FOR SELECT TO authenticated
    USING (bucket_id = 'attachments' AND app.has_module(app.attachment_path_sub(name), 'conversations'));
  CREATE POLICY attachments_insert ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'attachments' AND app.has_module(app.attachment_path_sub(name), 'conversations'));
  CREATE POLICY attachments_delete ON storage.objects FOR DELETE TO authenticated
    USING (bucket_id = 'attachments' AND app.can_manage_sub_account(app.attachment_path_sub(name)));
END;
$$;
--> statement-breakpoint
-- Incoming email now keeps its saved attachments (files stored by the server).
DROP FUNCTION app.record_inbound_email(uuid, text, text, text, text, text);
--> statement-breakpoint
CREATE FUNCTION app.record_inbound_email(p_channel_id uuid, p_from text, p_name text, p_subject text, p_body text, p_provider_message_id text, p_attachments jsonb)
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
  INSERT INTO public.messages (agency_id, sub_account_id, conversation_id, direction, channel, subject, body, status, provider_message_id, attachments)
  VALUES (ch.agency_id, ch.sub_account_id, v_conv, 'inbound', 'email', left(p_subject, 200), left(coalesce(p_body, ''), 10000), 'received', left(p_provider_message_id, 300), coalesce(p_attachments, '[]'::jsonb))
  ON CONFLICT (channel, provider_message_id) DO NOTHING
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.record_inbound_email(uuid, text, text, text, text, text, jsonb) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.record_inbound_email(uuid, text, text, text, text, text, jsonb) TO app_service;
