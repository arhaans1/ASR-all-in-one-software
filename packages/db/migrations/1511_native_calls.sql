ALTER TABLE "device_push_tokens" ADD COLUMN "voip_failures" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "device_push_tokens" ADD COLUMN "voip_disabled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "device_push_tokens" ADD COLUMN "call_version" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "device_push_tokens" ADD COLUMN "call_done" uuid;
--> statement-breakpoint

-- Calls that ring by themselves on the phone app (docs/MOBILE-APP.md "Calls"): CallKit on iPhones, ConnectionService on
-- Android. Adds to 1510 only: app.device_push_register with five arguments stays for a web app still being replaced.

-- As in 1510, plus how this install rings (`p_call_version`, 0: ordinary notifications). A PushKit token that's sent
-- again is on again, and leaves any other row that still has it (the same phone, before its ordinary token changed).
CREATE FUNCTION app.device_push_register(p_platform text, p_token text, p_device_id text, p_app_version text, p_voip_token text, p_call_version int) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_me uuid := auth.uid();
  v_id uuid;
  v_token text := CASE WHEN p_platform = 'ios' THEN lower(p_token) ELSE p_token END;
  v_voip text := CASE WHEN p_platform = 'ios' THEN lower(nullif(p_voip_token, '')) END;
  v_device text := left(nullif(btrim(p_device_id), ''), 100);
  v_calls int := greatest(0, least(coalesce(p_call_version, 0), 99));
BEGIN
  IF v_me IS NULL THEN RAISE EXCEPTION 'not signed in' USING ERRCODE = '42501'; END IF;
  IF app.impersonator_id() IS NOT NULL THEN RAISE EXCEPTION 'not while viewing as someone else' USING ERRCODE = '42501'; END IF;
  IF p_platform IS NULL OR p_platform NOT IN ('ios', 'android') THEN RAISE EXCEPTION 'unknown platform' USING ERRCODE = '22023'; END IF;
  IF NOT coalesce(CASE p_platform WHEN 'ios' THEN v_token ~ '^[0-9a-f]+$' AND length(v_token) BETWEEN 64 AND 400
      ELSE v_token ~ '^[A-Za-z0-9_:.-]+$' AND length(v_token) BETWEEN 32 AND 2000 END, false)
    OR (v_voip IS NOT NULL AND NOT (v_voip ~ '^[0-9a-f]+$' AND length(v_voip) BETWEEN 64 AND 400)) THEN
    RAISE EXCEPTION 'bad push token' USING ERRCODE = '22023';
  END IF;
  -- The phone's older token (its own only: a device id is just a name the app sends).
  DELETE FROM public.device_push_tokens WHERE user_id = v_me AND device_id = v_device AND platform = p_platform AND token <> v_token;
  IF v_voip IS NOT NULL THEN
    UPDATE public.device_push_tokens SET voip_token = NULL WHERE voip_token = v_voip AND token <> v_token;
  END IF;
  INSERT INTO public.device_push_tokens AS d (user_id, platform, push_provider, token, voip_token, device_id, app_version, call_version)
  VALUES (v_me, p_platform, CASE p_platform WHEN 'ios' THEN 'apns' ELSE 'fcm' END, v_token, v_voip, v_device, left(nullif(btrim(p_app_version), ''), 40), v_calls)
  ON CONFLICT (token) DO UPDATE SET user_id = v_me, platform = EXCLUDED.platform, push_provider = EXCLUDED.push_provider,
    voip_token = CASE WHEN d.user_id = v_me THEN coalesce(EXCLUDED.voip_token, d.voip_token) ELSE EXCLUDED.voip_token END,
    voip_failures = CASE WHEN d.user_id = v_me AND EXCLUDED.voip_token IS NULL THEN d.voip_failures ELSE 0 END,
    voip_disabled_at = CASE WHEN d.user_id = v_me AND EXCLUDED.voip_token IS NULL THEN d.voip_disabled_at END,
    call_version = EXCLUDED.call_version,
    device_id = EXCLUDED.device_id, app_version = EXCLUDED.app_version, badge_count = 0, failures = 0, disabled_at = NULL, last_seen_at = now(),
    last_sent_at = CASE WHEN d.user_id = v_me THEN d.last_sent_at END,
    created_at = CASE WHEN d.user_id = v_me THEN d.created_at ELSE now() END
  RETURNING d.id INTO v_id;
  DELETE FROM public.device_push_tokens WHERE id IN (
    SELECT id FROM public.device_push_tokens WHERE user_id = v_me ORDER BY (id = v_id) DESC, last_seen_at DESC OFFSET 10);
  RETURN v_id;
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.device_push_register(p_platform text, p_token text, p_device_id text, p_app_version text, p_voip_token text) RETURNS uuid
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.device_push_register(p_platform, p_token, p_device_id, p_app_version, p_voip_token, 0);
$$;
--> statement-breakpoint

-- As in 1510, plus the PushKit token while it works, and how the app rings.
CREATE OR REPLACE FUNCTION app.push_targets(p_user uuid) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT jsonb_agg(x.target) FROM (
    SELECT jsonb_build_object('endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth) AS target
    FROM public.push_subscriptions s WHERE s.user_id = p_user
    UNION ALL
    SELECT jsonb_build_object('native', true, 'id', d.id, 'platform', d.platform, 'provider', d.push_provider, 'token', d.token, 'badge', d.badge_count,
      'voip_token', CASE WHEN d.voip_disabled_at IS NULL THEN d.voip_token END, 'calls', d.call_version, 'call_done', d.call_done)
    FROM public.device_push_tokens d WHERE d.user_id = p_user AND d.disabled_at IS NULL) x;
$$;
--> statement-breakpoint

-- After a push to an iPhone's PushKit token (withService). Its failures turn off only that token: the phone still gets
-- its notifications, calls among them. `p_token` is the one used, so an answer about an old one never hits a new one.
CREATE FUNCTION app.native_voip_sent(p_id uuid, p_token text, p_ok boolean, p_gone boolean) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.device_push_tokens SET
    last_sent_at = CASE WHEN p_ok THEN now() ELSE last_sent_at END,
    voip_failures = CASE WHEN p_ok THEN 0 ELSE voip_failures + 1 END,
    voip_disabled_at = CASE WHEN p_ok THEN voip_disabled_at WHEN p_gone OR voip_failures >= 9 THEN coalesce(voip_disabled_at, now()) ELSE voip_disabled_at END
  WHERE id = p_id AND voip_token = p_token;
$$;
--> statement-breakpoint
-- This phone answered or declined the call itself, so the push that stops the ringing skips it (iOS would show the call
-- again for a moment). Only the person's own phone, and it changes nothing else.
CREATE FUNCTION app.device_call_done(p_device_id text, p_call uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.device_push_tokens SET call_done = p_call WHERE user_id = auth.uid() AND device_id = p_device_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.device_push_register(text, text, text, text, text, int), app.native_voip_sent(uuid, text, boolean, boolean), app.device_call_done(text, uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.device_push_register(text, text, text, text, text, int), app.device_call_done(text, uuid) TO authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.native_voip_sent(uuid, text, boolean, boolean) TO app_service;
