-- Conversation AI (docs/CONVERSATIONS.md "AI replies"): per-account settings, the "waiting for the AI" mark on
-- conversations, and the server functions that claim them and record the reply.

CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.conversation_ai FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.conversation_ai FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
ALTER TABLE public.conversation_ai ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Everyone with Conversations sees whether AI replies are on (the inbox shows it); admins change them.
CREATE POLICY conversation_ai_select ON public.conversation_ai FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'conversations'));
--> statement-breakpoint
CREATE POLICY conversation_ai_write ON public.conversation_ai FOR ALL TO authenticated
  USING (app.can_manage_sub_account(sub_account_id)) WITH CHECK (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
REVOKE ALL ON public.conversation_ai FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.conversation_ai TO authenticated;
--> statement-breakpoint
CREATE INDEX conversations_ai_pending_idx ON public.conversations (ai_pending_at) WHERE ai_pending_at IS NOT NULL;
--> statement-breakpoint

-- An inbound message on a channel the AI is on for marks the conversation as waiting (unless the team took it over or
-- the AI already handed it off). A team member's own reply in a conversation the AI was answering stops the AI there.
CREATE FUNCTION app.on_message_conversation_ai() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.direction = 'inbound' THEN
    UPDATE public.conversations c SET ai_pending_at = now()
    WHERE c.id = NEW.conversation_id AND c.ai_status IS DISTINCT FROM 'off' AND c.ai_status IS DISTINCT FROM 'handed_off'
      AND EXISTS (SELECT 1 FROM public.conversation_ai s WHERE s.sub_account_id = NEW.sub_account_id AND s.enabled AND NEW.channel = ANY (s.channels))
      AND app.feature_state(NEW.sub_account_id, 'conversations') = 'enabled';
  ELSIF NEW.sent_by IS NOT NULL THEN
    UPDATE public.conversations c SET ai_status = 'off', ai_pending_at = NULL
    WHERE c.id = NEW.conversation_id AND (c.ai_status = 'active' OR c.ai_pending_at IS NOT NULL);
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.on_message_conversation_ai() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER conversation_ai AFTER INSERT ON public.messages FOR EACH ROW
  WHEN (NEW.direction = 'inbound' OR (NEW.direction = 'outbound' AND NEW.sent_by IS NOT NULL))
  EXECUTE FUNCTION app.on_message_conversation_ai();
--> statement-breakpoint

-- Server: claims conversations waiting for the AI (each once), with what the reply needs: the channel of the last
-- incoming message, the contact's phone, the settings, the account's newest AI key (sealed), this month's AI and
-- WhatsApp usage, and the last 20 messages.
CREATE FUNCTION app.conversation_ai_claim(p_limit int)
RETURNS TABLE (conversation_id uuid, agency_id uuid, sub_account_id uuid, channel text, to_address text, pending_at timestamptz,
  business text, contact_name text, settings jsonb, provider text, model text, encrypted_key text, plan text,
  ai_used bigint, whatsapp_used bigint, history jsonb)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_month timestamptz := date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
BEGIN
  RETURN QUERY
  WITH due AS (
    SELECT c.id, c.ai_pending_at AS was FROM public.conversations c
    WHERE c.ai_pending_at IS NOT NULL
    ORDER BY c.ai_pending_at
    LIMIT least(greatest(p_limit, 1), 50)
    FOR UPDATE SKIP LOCKED
  ), claimed AS (
    UPDATE public.conversations c SET ai_pending_at = NULL
    FROM due WHERE c.id = due.id
    RETURNING c.id, c.agency_id, c.sub_account_id, c.contact_id, due.was
  )
  SELECT cl.id, cl.agency_id, cl.sub_account_id, last_in.channel,
    CASE WHEN last_in.channel IN ('whatsapp', 'whatsapp_qr') THEN ct.phone END,
    coalesce(cl.was, now()),
    sa.name, nullif(btrim(coalesce(ct.first_name, '') || ' ' || coalesce(ct.last_name, '')), ''),
    jsonb_build_object('name', s.name, 'instructions', s.instructions, 'knowledge', s.knowledge,
      'handoff_message', s.handoff_message, 'max_replies', s.max_replies),
    k.provider, k.model, k.encrypted_key, ag.plan,
    (SELECT coalesce(sum(u.quantity), 0)::bigint FROM public.usage_events u WHERE u.agency_id = cl.agency_id AND u.meter = 'ai_requests' AND u.occurred_at >= v_month),
    (SELECT coalesce(sum(u.quantity), 0)::bigint FROM public.usage_events u WHERE u.agency_id = cl.agency_id AND u.meter = 'whatsapp' AND u.occurred_at >= v_month),
    (SELECT coalesce(jsonb_agg(jsonb_build_object('d', h.direction, 'b', left(h.body, 1000), 'ai', h.origin IS NOT DISTINCT FROM 'ai') ORDER BY h.created_at), '[]'::jsonb)
     FROM (SELECT m.direction, m.body, m.origin, m.created_at FROM public.messages m
           WHERE m.conversation_id = cl.id AND m.direction IN ('inbound', 'outbound') AND m.channel <> 'email'
             AND m.status NOT IN ('failed', 'scheduled', 'cancelled') AND btrim(m.body) <> ''
           ORDER BY m.created_at DESC LIMIT 20) h)
  FROM claimed cl
  JOIN public.sub_accounts sa ON sa.id = cl.sub_account_id
  JOIN public.agencies ag ON ag.id = cl.agency_id
  JOIN public.contacts ct ON ct.id = cl.contact_id
  JOIN public.conversation_ai s ON s.sub_account_id = cl.sub_account_id AND s.enabled
  JOIN LATERAL (
    SELECT m.channel FROM public.messages m WHERE m.conversation_id = cl.id AND m.direction = 'inbound'
    ORDER BY m.created_at DESC LIMIT 1
  ) last_in ON last_in.channel = ANY (s.channels)
  LEFT JOIN LATERAL (
    SELECT c2.provider, c2.model, c2.encrypted_key FROM public.ai_credentials c2
    WHERE c2.sub_account_id = cl.sub_account_id ORDER BY c2.updated_at DESC LIMIT 1
  ) k ON true
  -- Conversations locked or hidden since the message came in: nothing runs (docs/HIERARCHY.md); the team sees it.
  WHERE app.feature_state(cl.sub_account_id, 'conversations') = 'enabled';
END; $$;
--> statement-breakpoint

-- Server: records the AI's reply (or the hand-off). Nothing happens if the team took the conversation over meanwhile.
-- The reply is an outbound message from no one (origin 'ai'): 'sent' on website chat (the widget shows it), 'queued'
-- on WhatsApp (the caller sends it). Handing off (asked for, or the reply limit reached) leaves a note for the team and
-- marks the conversation unread. Returns the message (if any) and the conversation's AI status.
CREATE FUNCTION app.conversation_ai_reply(p_conversation uuid, p_channel text, p_body text, p_handoff boolean, p_reason text,
  p_tokens int, p_provider text, p_model text)
RETURNS TABLE (message_id uuid, status text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  c record;
  v_max int;
  v_msg uuid;
  v_body text := left(btrim(coalesce(p_body, '')), 4000);
  v_status text;
BEGIN
  IF p_channel NOT IN ('chat', 'whatsapp', 'whatsapp_qr') THEN RAISE EXCEPTION 'bad channel' USING ERRCODE = '22023'; END IF;
  SELECT * INTO c FROM public.conversations WHERE id = p_conversation FOR UPDATE;
  IF NOT FOUND OR c.ai_status IN ('off', 'handed_off') THEN RETURN; END IF;
  SELECT s.max_replies INTO v_max FROM public.conversation_ai s WHERE s.sub_account_id = c.sub_account_id;
  IF p_provider IS NOT NULL THEN
    INSERT INTO public.usage_events (agency_id, sub_account_id, meter, quantity, metadata)
    VALUES (c.agency_id, c.sub_account_id, 'ai_requests', 1, jsonb_build_object('provider', p_provider, 'model', p_model, 'feature', 'conversation_ai'));
    IF coalesce(p_tokens, 0) > 0 THEN
      INSERT INTO public.usage_events (agency_id, sub_account_id, meter, quantity, metadata)
      VALUES (c.agency_id, c.sub_account_id, 'ai_tokens', p_tokens, jsonb_build_object('provider', p_provider));
    END IF;
  END IF;
  IF v_body <> '' THEN
    INSERT INTO public.messages (agency_id, sub_account_id, conversation_id, direction, channel, body, status, origin)
    VALUES (c.agency_id, c.sub_account_id, c.id, 'outbound', p_channel, v_body, CASE WHEN p_channel = 'chat' THEN 'sent' ELSE 'queued' END, 'ai')
    RETURNING id INTO v_msg;
    IF p_channel <> 'chat' THEN
      INSERT INTO public.usage_events (agency_id, sub_account_id, meter, quantity, metadata)
      VALUES (c.agency_id, c.sub_account_id, 'whatsapp', 1, jsonb_build_object('message_id', v_msg, 'feature', 'conversation_ai'));
    END IF;
  END IF;
  v_status := CASE WHEN p_handoff OR c.ai_replies + 1 >= coalesce(v_max, 10) THEN 'handed_off' ELSE 'active' END;
  UPDATE public.conversations SET ai_status = v_status, ai_replies = ai_replies + CASE WHEN v_msg IS NULL THEN 0 ELSE 1 END
  WHERE id = c.id;
  IF v_status = 'handed_off' THEN
    INSERT INTO public.messages (agency_id, sub_account_id, conversation_id, direction, channel, body, status)
    VALUES (c.agency_id, c.sub_account_id, c.id, 'note', 'note',
      'AI replies handed this conversation to the team' ||
        CASE WHEN p_handoff THEN coalesce(': ' || nullif(btrim(left(p_reason, 300)), ''), '.') ELSE ': it reached ' || coalesce(v_max, 10) || ' replies.' END,
      'sent');
    UPDATE public.conversations SET unread_count = greatest(unread_count, 1), status = 'open' WHERE id = c.id;
  END IF;
  RETURN QUERY SELECT v_msg, v_status;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.conversation_ai_claim(int), app.conversation_ai_reply(uuid, text, text, boolean, text, int, text, text) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.conversation_ai_claim(int), app.conversation_ai_reply(uuid, text, text, boolean, text, int, text, text) TO app_service;
