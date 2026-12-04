-- WhatsApp Cloud API onboarding (docs/WHATSAPP.md). Embedded Signup connects a client's number to ASR's own
-- Meta app; that app has one webhook (/api/channels/whatsapp), so events are routed by the number's
-- phone_number_id (messages, receipts) or the WhatsApp Business Account id (template reviews). The setup
-- guide's live checks also note when the last webhook (and the last incoming message) arrived.

-- The Embedded Signup channel(s) an event is for (server only, after Meta's signature was checked with
-- ASR's app secret). By phone number id; with none (template reviews), every channel on that business account.
CREATE FUNCTION app.whatsapp_embedded_channels(p_phone_number_id text, p_waba_id text)
RETURNS TABLE (id uuid, agency_id uuid, sub_account_id uuid, kind text, address text, display_name text, settings jsonb, encrypted_secret text, verify_token text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT m.id, m.agency_id, m.sub_account_id, m.kind, m.address, m.display_name, m.settings, m.encrypted_secret, m.verify_token
  FROM public.messaging_channels m
  WHERE m.kind = 'whatsapp' AND m.settings ->> 'mode' = 'embedded'
    AND CASE
      WHEN nullif(p_phone_number_id, '') IS NOT NULL THEN m.settings ->> 'phoneNumberId' = p_phone_number_id
      ELSE nullif(p_waba_id, '') IS NOT NULL AND m.settings ->> 'wabaId' = p_waba_id
    END;
$$;
--> statement-breakpoint

-- A signed webhook reached a WhatsApp (API) channel: noted at most every 5 minutes (and the first
-- incoming message), so the setup guide can show the webhook and Live mode as done.
CREATE FUNCTION app.whatsapp_webhook_seen(p_channel_id uuid, p_inbound boolean) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.messaging_channels SET
    settings = settings || jsonb_build_object('lastWebhookAt', now())
      || CASE WHEN p_inbound THEN jsonb_build_object('lastInboundAt', now()) ELSE '{}'::jsonb END
  WHERE id = p_channel_id AND kind = 'whatsapp'
    AND (coalesce((settings ->> 'lastWebhookAt')::timestamptz, 'epoch'::timestamptz) < now() - interval '5 minutes'
      OR (p_inbound AND coalesce((settings ->> 'lastInboundAt')::timestamptz, 'epoch'::timestamptz) < now() - interval '5 minutes'));
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.whatsapp_embedded_channels(text, text), app.whatsapp_webhook_seen(uuid, boolean) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.whatsapp_embedded_channels(text, text), app.whatsapp_webhook_seen(uuid, boolean) TO app_service;
