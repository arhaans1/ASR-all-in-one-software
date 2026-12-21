-- Sign-in codes by email or WhatsApp (docs/ARCHITECTURE.md "Sign-in codes"). Server-only: the codes table has no rights
-- for anon or authenticated, and only app_service may issue or check a code. People read their own sign-in WhatsApp
-- number and can remove it; saving one goes through a code sent to it (purpose 'verify_phone').
--
-- Limits, the same whether or not an account matches (a row is written either way, so nothing tells them apart):
--   one code a minute per address or number, 5 in 15 minutes per address or number, 20 in 15 minutes per IP;
--   a code lasts 10 minutes, works once, is replaced by the next one, and locks after 5 wrong tries.

ALTER TABLE public.login_otps ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.login_phones ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.login_otps, public.login_phones FROM anon, authenticated;
--> statement-breakpoint
CREATE POLICY login_phones_own ON public.login_phones FOR SELECT TO authenticated USING (user_id = (SELECT auth.uid()));
--> statement-breakpoint
GRANT SELECT ON public.login_phones TO authenticated;
--> statement-breakpoint

-- A new code for an email address or WhatsApp number (the server made the code, its salt and HMAC; the code itself
-- never reaches the database). status: 'sent' (user_id null: no account, so the server sends nothing but answers the
-- same), 'cooldown' / 'rate_limited' (wait_seconds), or 'taken' (verify_phone only: another person signs in with it).
CREATE FUNCTION app.login_otp_issue(p_channel text, p_purpose text, p_identifier text, p_ip_hash text, p_code_hash text, p_salt text, p_user uuid DEFAULT NULL)
RETURNS TABLE (status text, otp_id uuid, user_id uuid, wait_seconds int)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_ident text := btrim(coalesce(p_identifier, ''));
  v_ip text := nullif(btrim(coalesce(p_ip_hash, '')), '');
  v_last timestamptz;
  v_first timestamptz;
  v_count int;
  v_user uuid;
  v_id uuid;
BEGIN
  IF p_channel IS NULL OR p_channel NOT IN ('email', 'whatsapp') OR p_purpose IS NULL OR p_purpose NOT IN ('login', 'verify_phone') THEN
    RAISE EXCEPTION 'bad channel or purpose' USING ERRCODE = '22023';
  END IF;
  IF p_channel = 'email' THEN
    v_ident := lower(v_ident);
    IF length(v_ident) > 320 OR v_ident !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' THEN RAISE EXCEPTION 'bad email' USING ERRCODE = '22023'; END IF;
  ELSIF v_ident !~ '^\+[1-9][0-9]{7,14}$' THEN
    RAISE EXCEPTION 'bad phone number' USING ERRCODE = '22023';
  END IF;
  IF p_purpose = 'verify_phone' AND (p_channel <> 'whatsapp' OR p_user IS NULL) THEN RAISE EXCEPTION 'verify_phone needs a person and WhatsApp' USING ERRCODE = '22023'; END IF;
  IF coalesce(p_code_hash, '') !~ '^[0-9a-f]{64}$' OR coalesce(p_salt, '') !~ '^[0-9a-f]{32}$' THEN RAISE EXCEPTION 'bad code hash' USING ERRCODE = '22023'; END IF;
  IF v_ip IS NOT NULL AND v_ip !~ '^[0-9a-f]{64}$' THEN RAISE EXCEPTION 'bad ip hash' USING ERRCODE = '22023'; END IF;

  -- One request at a time per address or number, so two quick sends can't both pass the limits.
  PERFORM pg_advisory_xact_lock(hashtext('login_otp:' || p_channel || ':' || v_ident));

  -- Old codes are of no use after a day.
  DELETE FROM public.login_otps o WHERE o.created_at < now() - interval '1 day';

  SELECT max(o.created_at), min(o.created_at), count(*) INTO v_last, v_first, v_count
  FROM public.login_otps o
  WHERE o.channel = p_channel AND o.identifier = v_ident AND o.created_at > now() - interval '15 minutes';
  IF v_last > now() - interval '60 seconds' THEN
    RETURN QUERY SELECT 'cooldown'::text, NULL::uuid, NULL::uuid, greatest(1, ceil(60 - extract(epoch FROM now() - v_last)))::int;
    RETURN;
  END IF;
  IF v_count >= 5 THEN
    RETURN QUERY SELECT 'rate_limited'::text, NULL::uuid, NULL::uuid, greatest(1, ceil(900 - extract(epoch FROM now() - v_first)))::int;
    RETURN;
  END IF;
  IF v_ip IS NOT NULL THEN
    SELECT min(o.created_at), count(*) INTO v_first, v_count
    FROM public.login_otps o WHERE o.ip_hash = v_ip AND o.created_at > now() - interval '15 minutes';
    IF v_count >= 20 THEN
      RETURN QUERY SELECT 'rate_limited'::text, NULL::uuid, NULL::uuid, greatest(1, ceil(900 - extract(epoch FROM now() - v_first)))::int;
      RETURN;
    END IF;
  END IF;

  IF p_purpose = 'verify_phone' THEN
    SELECT p.id INTO v_user FROM public.profiles p WHERE p.id = p_user;
    IF v_user IS NULL THEN RAISE EXCEPTION 'unknown person' USING ERRCODE = '22023'; END IF;
    IF EXISTS (SELECT 1 FROM public.login_phones lp WHERE lp.phone = v_ident AND lp.user_id <> v_user) THEN
      RETURN QUERY SELECT 'taken'::text, NULL::uuid, NULL::uuid, 0;
      RETURN;
    END IF;
  ELSIF p_channel = 'email' THEN
    SELECT u.id INTO v_user FROM auth.users u JOIN public.profiles p ON p.id = u.id WHERE lower(u.email) = v_ident ORDER BY p.created_at LIMIT 1;
  ELSE
    SELECT lp.user_id INTO v_user FROM public.login_phones lp WHERE lp.phone = v_ident;
  END IF;

  -- Only the newest code works.
  UPDATE public.login_otps o SET consumed_at = now()
  WHERE o.channel = p_channel AND o.purpose = p_purpose AND o.identifier = v_ident AND o.consumed_at IS NULL;

  INSERT INTO public.login_otps (channel, purpose, identifier, user_id, code_hash, salt, ip_hash, expires_at)
  VALUES (p_channel, p_purpose, v_ident, v_user, p_code_hash, p_salt, v_ip, now() + interval '10 minutes')
  RETURNING id INTO v_id;
  RETURN QUERY SELECT 'sent'::text, v_id, v_user, 0;
END; $$;
--> statement-breakpoint

-- The newest unused code for an address or number and its salt, so the server can hash what was typed.
CREATE FUNCTION app.login_otp_pending(p_channel text, p_purpose text, p_identifier text) RETURNS TABLE (otp_id uuid, salt text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT o.id, o.salt FROM public.login_otps o
  WHERE o.channel = p_channel AND o.purpose = p_purpose
    AND o.identifier = CASE WHEN p_channel = 'email' THEN lower(btrim(p_identifier)) ELSE btrim(p_identifier) END
    AND o.consumed_at IS NULL
  ORDER BY o.created_at DESC LIMIT 1;
$$;
--> statement-breakpoint

-- Checks a typed code (its HMAC) against one code, once, under a row lock. status: 'ok' (login: user_id and the
-- account's email, for the server to open a Supabase session; verify_phone: the number is now the person's sign-in
-- number), 'wrong' (attempts_left), 'locked' (5 wrong tries), 'expired', 'invalid' (used, replaced or not theirs) or
-- 'taken' (verify_phone: someone else saved that number meanwhile). A code for an address with no account never
-- matches, and counts its wrong tries the same way.
CREATE FUNCTION app.login_otp_verify(p_otp uuid, p_code_hash text, p_user uuid DEFAULT NULL)
RETURNS TABLE (status text, user_id uuid, email text, attempts_left int)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  r public.login_otps;
  v_tries int;
BEGIN
  SELECT * INTO r FROM public.login_otps o WHERE o.id = p_otp FOR UPDATE;
  IF NOT FOUND OR r.consumed_at IS NOT NULL THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::uuid, NULL::text, 0;
    RETURN;
  END IF;
  IF r.purpose = 'verify_phone' AND r.user_id IS DISTINCT FROM p_user THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::uuid, NULL::text, 0;
    RETURN;
  END IF;
  IF r.expires_at <= now() THEN
    UPDATE public.login_otps o SET consumed_at = now() WHERE o.id = r.id;
    RETURN QUERY SELECT 'expired'::text, NULL::uuid, NULL::text, 0;
    RETURN;
  END IF;
  IF r.attempts >= 5 THEN
    UPDATE public.login_otps o SET consumed_at = now() WHERE o.id = r.id;
    RETURN QUERY SELECT 'locked'::text, NULL::uuid, NULL::text, 0;
    RETURN;
  END IF;
  IF r.user_id IS NULL OR coalesce(p_code_hash, '') <> r.code_hash THEN
    v_tries := r.attempts + 1;
    UPDATE public.login_otps o SET attempts = v_tries, consumed_at = CASE WHEN v_tries >= 5 THEN now() END WHERE o.id = r.id;
    RETURN QUERY SELECT CASE WHEN v_tries >= 5 THEN 'locked' ELSE 'wrong' END::text, NULL::uuid, NULL::text, greatest(0, 5 - v_tries);
    RETURN;
  END IF;

  UPDATE public.login_otps o SET consumed_at = now() WHERE o.id = r.id;
  IF r.purpose = 'verify_phone' THEN
    BEGIN
      INSERT INTO public.login_phones AS lp (user_id, phone, verified_at) VALUES (r.user_id, r.identifier, now())
      ON CONFLICT (user_id) DO UPDATE SET phone = excluded.phone, verified_at = excluded.verified_at;
    EXCEPTION WHEN unique_violation THEN
      RETURN QUERY SELECT 'taken'::text, NULL::uuid, NULL::text, 0;
      RETURN;
    END;
    RETURN QUERY SELECT 'ok'::text, r.user_id, NULL::text, 0;
    RETURN;
  END IF;
  RETURN QUERY SELECT 'ok'::text, r.user_id, (SELECT u.email::text FROM auth.users u WHERE u.id = r.user_id), 0;
END; $$;
--> statement-breakpoint

-- The person removes their own sign-in WhatsApp number (not while someone is viewing as them with "Log in as").
CREATE FUNCTION app.remove_my_login_phone() RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_n int;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'not signed in' USING ERRCODE = '42501'; END IF;
  IF app.impersonator_id() IS NOT NULL THEN RAISE EXCEPTION 'they change their own sign-in' USING ERRCODE = '42501'; END IF;
  DELETE FROM public.login_phones lp WHERE lp.user_id = auth.uid();
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n > 0;
END; $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.login_otp_issue(text, text, text, text, text, text, uuid), app.login_otp_pending(text, text, text),
  app.login_otp_verify(uuid, text, uuid), app.remove_my_login_phone() FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.login_otp_issue(text, text, text, text, text, text, uuid), app.login_otp_pending(text, text, text),
  app.login_otp_verify(uuid, text, uuid) TO app_service;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.remove_my_login_phone() TO authenticated;
