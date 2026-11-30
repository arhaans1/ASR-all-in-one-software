-- Conversations: channels, threads, messages.

-- Channels: admins manage; secrets never readable through the API roles.
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.messaging_channels FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR DELETE ON public.messaging_channels FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.messaging_channels ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY messaging_channels_select ON public.messaging_channels FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'conversations'));
--> statement-breakpoint
CREATE POLICY messaging_channels_write ON public.messaging_channels FOR ALL TO authenticated
  USING (app.can_manage_sub_account(sub_account_id)) WITH CHECK (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
REVOKE ALL ON public.messaging_channels FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT (id, agency_id, sub_account_id, kind, address, display_name, settings, verify_token, last_error, created_by, created_at, updated_at),
  INSERT, UPDATE, DELETE ON public.messaging_channels TO authenticated;
--> statement-breakpoint

CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.conversations FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER UPDATE OF status, assigned_user_id OR DELETE ON public.conversations FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.conversations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY conversations_rw ON public.conversations FOR ALL TO authenticated
  USING (app.has_module(sub_account_id, 'conversations')) WITH CHECK (app.has_module(sub_account_id, 'conversations'));
--> statement-breakpoint

-- Messages: people with the module read and write outbound messages / notes as themselves.
-- Inbound messages and delivery updates arrive only through the server functions below.
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE TRIGGER audit AFTER DELETE ON public.messages FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE POLICY messages_select ON public.messages FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'conversations'));
--> statement-breakpoint
CREATE POLICY messages_insert ON public.messages FOR INSERT TO authenticated
  WITH CHECK (app.has_module(sub_account_id, 'conversations') AND direction IN ('outbound', 'note') AND sent_by = auth.uid()
    AND status IN ('queued', 'sent'));
--> statement-breakpoint
CREATE POLICY messages_delete ON public.messages FOR DELETE TO authenticated
  USING (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
REVOKE UPDATE, TRUNCATE ON public.messages FROM anon, authenticated;
--> statement-breakpoint

-- Keeps the thread's last message, preview and unread count in step.
CREATE FUNCTION app.touch_conversation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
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
CREATE TRIGGER touch_conversation AFTER INSERT ON public.messages FOR EACH ROW EXECUTE FUNCTION app.touch_conversation();
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.touch_conversation() FROM public, authenticated;
--> statement-breakpoint

-- ── Server-only (app_service) ────────────────────────────────────────────────────────

-- A client's channel with its encrypted secret (for sending, or verifying a webhook).
CREATE FUNCTION app.get_messaging_channel(p_channel_id uuid, p_sub_account_id uuid DEFAULT NULL, p_kind text DEFAULT NULL)
RETURNS TABLE (id uuid, agency_id uuid, sub_account_id uuid, kind text, address text, display_name text, settings jsonb, encrypted_secret text, verify_token text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT m.id, m.agency_id, m.sub_account_id, m.kind, m.address, m.display_name, m.settings, m.encrypted_secret, m.verify_token
  FROM public.messaging_channels m
  WHERE (p_channel_id IS NOT NULL AND m.id = p_channel_id)
     OR (p_channel_id IS NULL AND m.sub_account_id = p_sub_account_id AND m.kind = p_kind);
$$;
--> statement-breakpoint

-- Result of sending an outbound message (or a delivery / read receipt later).
CREATE FUNCTION app.set_message_status(p_message_id uuid, p_status text, p_provider_message_id text, p_error text)
RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.messages SET status = p_status, provider_message_id = coalesce(left(p_provider_message_id, 300), provider_message_id), error = left(p_error, 500)
  WHERE id = p_message_id AND direction = 'outbound' AND p_status IN ('sent', 'delivered', 'read', 'failed');
$$;
--> statement-breakpoint
CREATE FUNCTION app.update_message_status(p_channel text, p_provider_message_id text, p_status text, p_error text)
RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.messages SET status = p_status, error = coalesce(left(p_error, 500), error)
  WHERE channel = p_channel AND provider_message_id = p_provider_message_id AND direction = 'outbound'
    AND p_status IN ('sent', 'delivered', 'read', 'failed')
    AND (CASE p_status WHEN 'sent' THEN 1 WHEN 'delivered' THEN 2 WHEN 'read' THEN 3 ELSE 4 END)
      > (CASE status WHEN 'queued' THEN 0 WHEN 'sent' THEN 1 WHEN 'delivered' THEN 2 WHEN 'read' THEN 3 ELSE 4 END);
$$;
--> statement-breakpoint

-- An incoming WhatsApp message: finds the contact by phone digits (or creates one), opens the
-- thread and stores the message once (repeat deliveries are ignored).
CREATE FUNCTION app.record_inbound_message(p_channel_id uuid, p_from text, p_name text, p_body text, p_provider_message_id text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  ch record;
  v_digits text := regexp_replace(coalesce(p_from, ''), '\D', '', 'g');
  v_contact uuid;
  v_conv uuid;
  v_id uuid;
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

  INSERT INTO public.conversations (agency_id, sub_account_id, contact_id) VALUES (ch.agency_id, ch.sub_account_id, v_contact)
  ON CONFLICT (contact_id) DO UPDATE SET status = public.conversations.status
  RETURNING id INTO v_conv;
  INSERT INTO public.messages (agency_id, sub_account_id, conversation_id, direction, channel, body, status, provider_message_id)
  VALUES (ch.agency_id, ch.sub_account_id, v_conv, 'inbound', ch.kind, left(coalesce(p_body, ''), 10000), 'received', left(p_provider_message_id, 300))
  ON CONFLICT (channel, provider_message_id) DO NOTHING
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION app.set_channel_error(p_channel_id uuid, p_error text)
RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.messaging_channels SET last_error = left(p_error, 500) WHERE id = p_channel_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.get_messaging_channel(uuid, uuid, text), app.set_message_status(uuid, text, text, text),
  app.update_message_status(text, text, text, text), app.record_inbound_message(uuid, text, text, text, text),
  app.set_channel_error(uuid, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.get_messaging_channel(uuid, uuid, text), app.set_message_status(uuid, text, text, text),
  app.update_message_status(text, text, text, text), app.record_inbound_message(uuid, text, text, text, text),
  app.set_channel_error(uuid, text) TO app_service;
