-- Incoming WhatsApp photos, videos, voice notes and documents (Cloud API and QR). The message is stored straight away
-- with a label ("[Photo] caption"); the file itself is marked in messages.pending_media and saved into the private
-- "attachments" bucket by the every-minute tick (server only), then shown on the message.

-- Server: marks an incoming message's file to be saved (right after app.record_inbound_message).
CREATE FUNCTION app.set_inbound_media(p_channel_id uuid, p_provider_message_id text, p_media jsonb) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.messages m SET pending_media = jsonb_strip_nulls(jsonb_build_object(
      'kind', p_media ->> 'kind',
      'mimeType', left(coalesce(p_media ->> 'mimeType', ''), 100),
      'filename', left(p_media ->> 'filename', 200),
      'mediaId', left(p_media ->> 'mediaId', 100),
      'raw', p_media ->> 'raw',
      'tries', 0))
  FROM public.messaging_channels ch
  WHERE ch.id = p_channel_id AND ch.kind IN ('whatsapp', 'whatsapp_qr')
    AND m.sub_account_id = ch.sub_account_id AND m.channel = ch.kind AND m.direction = 'inbound'
    AND m.provider_message_id = p_provider_message_id AND m.attachments = '[]'::jsonb AND m.pending_media IS NULL
    AND p_media ->> 'kind' IN ('image', 'video', 'audio', 'document', 'sticker')
    AND length(coalesce(p_media ->> 'raw', '')) <= 20000;
$$;
--> statement-breakpoint
-- Server: files that are due to be saved. Each claim counts a try and waits a little longer before the next one; after
-- 4 tries (or 3 days) it gives up and the label stays, with a note.
CREATE FUNCTION app.inbound_media_due(p_limit int)
RETURNS TABLE (id uuid, sub_account_id uuid, channel text, channel_id uuid, media jsonb, created_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.messages m SET pending_media = NULL,
    body = left(concat_ws(' ', nullif(m.body, ''), '(the file couldn''t be saved)'), 10000)
  WHERE m.pending_media IS NOT NULL
    AND (coalesce((m.pending_media ->> 'tries')::int, 0) >= 4 OR m.created_at < now() - interval '3 days');

  RETURN QUERY
  WITH due AS (
    SELECT m.id FROM public.messages m
    WHERE m.pending_media IS NOT NULL AND coalesce((m.pending_media ->> 'nextAt')::timestamptz, '-infinity') <= now()
    ORDER BY m.created_at
    LIMIT least(greatest(p_limit, 1), 50)
    FOR UPDATE SKIP LOCKED
  ), claimed AS (
    UPDATE public.messages m SET pending_media = m.pending_media || jsonb_build_object(
        'tries', coalesce((m.pending_media ->> 'tries')::int, 0) + 1,
        'nextAt', now() + make_interval(mins => 2 * (coalesce((m.pending_media ->> 'tries')::int, 0) + 1)))
    FROM due WHERE m.id = due.id
    RETURNING m.id, m.sub_account_id, m.channel, m.pending_media, m.created_at
  )
  SELECT c.id, c.sub_account_id, c.channel, ch.id, c.pending_media, c.created_at
  FROM claimed c
  LEFT JOIN public.messaging_channels ch ON ch.sub_account_id = c.sub_account_id AND ch.kind = c.channel;
END; $$;
--> statement-breakpoint
-- Server: the saved file (or none, with a note such as "file too big to save") goes on the message.
CREATE FUNCTION app.set_inbound_media_files(p_message_id uuid, p_attachments jsonb, p_note text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.messages SET
    attachments = coalesce(p_attachments, '[]'::jsonb),
    pending_media = NULL,
    body = left(concat_ws(' ', nullif(body, ''), nullif(p_note, '')), 10000)
  WHERE id = p_message_id AND direction = 'inbound' AND pending_media IS NOT NULL AND attachments = '[]'::jsonb;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.set_inbound_media(uuid, text, jsonb), app.inbound_media_due(int), app.set_inbound_media_files(uuid, jsonb, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.set_inbound_media(uuid, text, jsonb), app.inbound_media_due(int), app.set_inbound_media_files(uuid, jsonb, text) TO app_service;
