-- WhatsApp Embedded Signup: numbers that couldn't be registered right away (a Meta virtual number whose display
-- name is in review answers /register with "(#100) Invalid parameter"). The channel is saved with the token as
-- "pending registration" and finished later: on Meta's account_update / phone_number_name_update webhooks, by
-- the jobs tick (with back-off), or with the Retry registration button. Server only (app_service).

-- Saves a number's registration progress: merges the settings patch, and sets the display number and the
-- encrypted secret (a new PIN) when given. Clears the channel's last error once the number is registered.
CREATE FUNCTION app.whatsapp_set_registration(p_channel_id uuid, p_settings jsonb, p_address text, p_encrypted_secret text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.messaging_channels SET
    settings = settings || coalesce(p_settings, '{}'::jsonb),
    address = coalesce(nullif(p_address, ''), address),
    encrypted_secret = coalesce(nullif(p_encrypted_secret, ''), encrypted_secret),
    last_error = CASE WHEN p_settings ->> 'registration' = 'done' THEN NULL ELSE last_error END
  WHERE id = p_channel_id AND kind = 'whatsapp' AND settings ->> 'mode' = 'embedded';
$$;
--> statement-breakpoint

-- Pending numbers due for another automatic try (the jobs tick), oldest first.
CREATE FUNCTION app.whatsapp_registrations_due(p_limit integer)
RETURNS TABLE (id uuid, agency_id uuid, sub_account_id uuid, kind text, address text, display_name text, settings jsonb, encrypted_secret text, verify_token text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT m.id, m.agency_id, m.sub_account_id, m.kind, m.address, m.display_name, m.settings, m.encrypted_secret, m.verify_token
  FROM public.messaging_channels m
  WHERE m.kind = 'whatsapp' AND m.settings ->> 'mode' = 'embedded' AND m.settings ->> 'registration' = 'pending'
    AND nullif(m.settings ->> 'registrationNextAt', '') IS NOT NULL
    AND (m.settings ->> 'registrationNextAt')::timestamptz <= now()
  ORDER BY (m.settings ->> 'registrationNextAt')::timestamptz
  LIMIT least(greatest(coalesce(p_limit, 5), 1), 50);
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.whatsapp_set_registration(uuid, jsonb, text, text), app.whatsapp_registrations_due(integer) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.whatsapp_set_registration(uuid, jsonb, text, text), app.whatsapp_registrations_due(integer) TO app_service;
