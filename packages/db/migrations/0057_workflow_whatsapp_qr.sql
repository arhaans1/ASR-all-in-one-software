-- Automations can send through WhatsApp (QR). It counts against the same monthly WhatsApp limit.
CREATE OR REPLACE FUNCTION app.workflow_queue_message(p_id uuid, p_channel text, p_subject text, p_body text, p_limit int)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  e record;
  v_conv uuid;
  v_msg uuid;
  v_meter text := CASE WHEN p_channel = 'email' THEN 'email' ELSE 'whatsapp' END;
BEGIN
  IF p_channel NOT IN ('email', 'whatsapp', 'whatsapp_qr') THEN RAISE EXCEPTION 'bad channel' USING ERRCODE = '22023'; END IF;
  SELECT * INTO e FROM public.workflow_enrollments WHERE id = p_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF p_limit IS NOT NULL AND (
    SELECT coalesce(sum(u.quantity), 0) FROM public.usage_events u
    WHERE u.agency_id = e.agency_id AND u.meter = v_meter AND u.occurred_at >= date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
  ) + 1 > p_limit THEN
    RAISE EXCEPTION 'plan limit reached' USING ERRCODE = 'P0004';
  END IF;
  INSERT INTO public.conversations (agency_id, sub_account_id, contact_id) VALUES (e.agency_id, e.sub_account_id, e.contact_id)
  ON CONFLICT (contact_id) DO UPDATE SET status = public.conversations.status
  RETURNING id INTO v_conv;
  INSERT INTO public.messages (agency_id, sub_account_id, conversation_id, direction, channel, subject, body, status)
  VALUES (e.agency_id, e.sub_account_id, v_conv, 'outbound', p_channel, left(p_subject, 200), left(p_body, 10000), 'queued')
  RETURNING id INTO v_msg;
  INSERT INTO public.usage_events (agency_id, sub_account_id, meter, quantity, metadata)
  VALUES (e.agency_id, e.sub_account_id, v_meter, 1, jsonb_build_object('message_id', v_msg, 'workflow_id', e.workflow_id));
  RETURN v_msg;
END; $$;
