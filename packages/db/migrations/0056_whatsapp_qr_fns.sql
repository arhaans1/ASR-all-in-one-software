-- WhatsApp (QR): login sessions for the always-on worker. Users never touch them; the worker uses
-- these server-only functions (app_service) to read and write the encrypted session.
ALTER TABLE public.whatsapp_qr_auth ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.whatsapp_qr_auth FROM anon, authenticated;
--> statement-breakpoint
-- Keys change constantly while connected; only removals (logging out) are audited.
CREATE TRIGGER audit AFTER DELETE ON public.whatsapp_qr_auth FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE FUNCTION app.wa_auth_read(p_channel_id uuid, p_keys text[]) RETURNS TABLE (key text, encrypted_value text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT a.key, a.encrypted_value FROM public.whatsapp_qr_auth a WHERE a.channel_id = p_channel_id AND a.key = ANY (p_keys);
$$;
--> statement-breakpoint
-- p_values: { key: encrypted value, or null to remove }.
CREATE FUNCTION app.wa_auth_write(p_channel_id uuid, p_values jsonb) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE ch record; e record;
BEGIN
  SELECT * INTO ch FROM public.messaging_channels WHERE id = p_channel_id AND kind = 'whatsapp_qr';
  IF NOT FOUND THEN RETURN; END IF;
  FOR e IN SELECT * FROM jsonb_each(p_values) LOOP
    IF e.value IS NULL OR jsonb_typeof(e.value) = 'null' THEN
      DELETE FROM public.whatsapp_qr_auth WHERE channel_id = p_channel_id AND key = e.key;
    ELSE
      INSERT INTO public.whatsapp_qr_auth (agency_id, sub_account_id, channel_id, key, encrypted_value)
      VALUES (ch.agency_id, ch.sub_account_id, p_channel_id, e.key, e.value #>> '{}')
      ON CONFLICT (channel_id, key) DO UPDATE SET encrypted_value = excluded.encrypted_value, updated_at = now();
    END IF;
  END LOOP;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.wa_auth_clear(p_channel_id uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  DELETE FROM public.whatsapp_qr_auth WHERE channel_id = p_channel_id;
$$;
--> statement-breakpoint
-- The QR channels the worker keeps connected (reconnects them after a restart).
CREATE FUNCTION app.wa_qr_channels() RETURNS TABLE (id uuid, sub_account_id uuid, status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.id, c.sub_account_id, coalesce(c.settings ->> 'status', 'disconnected') FROM public.messaging_channels c WHERE c.kind = 'whatsapp_qr';
$$;
--> statement-breakpoint
-- The worker reports the connection: connecting / qr / connected / disconnected, the phone number, a problem.
CREATE FUNCTION app.wa_qr_set_state(p_channel_id uuid, p_status text, p_address text, p_error text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.messaging_channels
  SET settings = settings || jsonb_build_object('status', p_status, 'statusAt', now()),
      address = coalesce(nullif(p_address, ''), address),
      last_error = p_error
  WHERE id = p_channel_id AND kind = 'whatsapp_qr' AND p_status IN ('connecting', 'qr', 'connected', 'disconnected');
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.wa_auth_read(uuid, text[]), app.wa_auth_write(uuid, jsonb), app.wa_auth_clear(uuid), app.wa_qr_channels(), app.wa_qr_set_state(uuid, text, text, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.wa_auth_read(uuid, text[]), app.wa_auth_write(uuid, jsonb), app.wa_auth_clear(uuid), app.wa_qr_channels(), app.wa_qr_set_state(uuid, text, text, text) TO app_service;
