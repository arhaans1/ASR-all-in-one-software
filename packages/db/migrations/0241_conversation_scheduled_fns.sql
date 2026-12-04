-- "Send later" in Conversations. A scheduled message is saved with status 'scheduled' and goes out from the
-- every-minute tick (app.messages_scheduled_due, server only). Until then it can be cancelled.
-- People with Conversations may save their own scheduled messages (same rules as sending now).
ALTER POLICY messages_insert ON public.messages
  WITH CHECK (app.has_module(sub_account_id, 'conversations') AND app.conversation_in_scope(conversation_id) AND direction IN ('outbound', 'note') AND sent_by = auth.uid()
    AND (status IN ('queued', 'sent') OR (status = 'scheduled' AND direction = 'outbound' AND scheduled_for > now())));
--> statement-breakpoint
-- A scheduled message doesn't move the conversation up the inbox until it's sent.
CREATE OR REPLACE FUNCTION app.touch_conversation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.status = 'scheduled' THEN RETURN NULL; END IF;
  UPDATE public.conversations c SET
    last_message_at = NEW.created_at,
    last_message_preview = left(regexp_replace(coalesce(NEW.subject || ': ', '') || NEW.body, '\s+', ' ', 'g'), 140),
    unread_count = CASE WHEN NEW.direction = 'inbound' THEN c.unread_count + 1 ELSE c.unread_count END,
    status = CASE WHEN NEW.direction = 'inbound' THEN 'open' ELSE c.status END,
    last_inbound_whatsapp_at = CASE WHEN NEW.direction = 'inbound' AND NEW.channel = 'whatsapp' THEN NEW.created_at ELSE c.last_inbound_whatsapp_at END
  WHERE c.id = NEW.conversation_id;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
-- Server: claims scheduled messages that are due. Each is moved to 'queued' at now() (so it sits where it was sent in
-- the thread), the conversation is moved up the inbox, usage is recorded, and the contact's current address comes back.
CREATE FUNCTION app.messages_scheduled_due(p_limit int)
RETURNS TABLE (id uuid, agency_id uuid, sub_account_id uuid, channel text, subject text, body text, template jsonb,
  email text, phone text, last_inbound_whatsapp_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  RETURN QUERY
  WITH due AS (
    SELECT m.id FROM public.messages m
    WHERE m.status = 'scheduled' AND m.scheduled_for <= now()
    ORDER BY m.scheduled_for
    LIMIT least(greatest(p_limit, 1), 200)
    FOR UPDATE SKIP LOCKED
  ), claimed AS (
    UPDATE public.messages m SET status = 'queued', created_at = now() FROM due WHERE m.id = due.id RETURNING m.*
  ), touched AS (
    UPDATE public.conversations c SET last_message_at = now(),
      last_message_preview = left(regexp_replace(coalesce(cl.subject || ': ', '') || cl.body, '\s+', ' ', 'g'), 140)
    FROM claimed cl WHERE c.id = cl.conversation_id
    RETURNING c.id
  ), used AS (
    INSERT INTO public.usage_events (agency_id, sub_account_id, meter, quantity, metadata)
    SELECT cl.agency_id, cl.sub_account_id, CASE WHEN cl.channel = 'email' THEN 'email' ELSE 'whatsapp' END, 1,
      jsonb_build_object('message_id', cl.id, 'scheduled', true)
    FROM claimed cl
    RETURNING 1
  )
  SELECT cl.id, cl.agency_id, cl.sub_account_id, cl.channel, cl.subject, cl.body, cl.template, ct.email, ct.phone, v.last_inbound_whatsapp_at
  FROM claimed cl
  JOIN public.conversations v ON v.id = cl.conversation_id
  JOIN public.contacts ct ON ct.id = v.contact_id;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.messages_scheduled_due(int) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.messages_scheduled_due(int) TO app_service;
--> statement-breakpoint
-- Calls off a scheduled message: whoever scheduled it, or an admin of the account (messages have no UPDATE for users).
CREATE FUNCTION app.cancel_scheduled_message(p_message_id uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_ok boolean;
BEGIN
  UPDATE public.messages m SET status = 'cancelled'
  WHERE m.id = p_message_id AND m.status = 'scheduled'
    AND app.has_module(m.sub_account_id, 'conversations') AND app.conversation_in_scope(m.conversation_id)
    AND (m.sent_by = auth.uid() OR app.can_manage_sub_account(m.sub_account_id));
  v_ok := FOUND;
  RETURN v_ok;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.cancel_scheduled_message(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.cancel_scheduled_message(uuid) TO authenticated;
