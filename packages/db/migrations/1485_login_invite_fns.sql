-- Invitations on /login (docs/ARCHITECTURE.md "Sign-in codes"): /login?next=/invite/<token> or /admin/join/<token>
-- shows the invitation's own email, locked, and a sign-in code for it works even before the person has an account
-- (purpose 'invite'; the server then makes the account for exactly that email and signs them in). Server-only, like
-- the other code functions: app_service alone runs them.

-- The pending invitation behind a link, for the signed-out sign-in page: its kind ('team': an agency or client account
-- invitation, /invite/<token>; 'super_admin': /admin/join/<token>), the invited email (lower case) and the place's name.
-- Nothing for an unknown, used, cancelled or expired link.
CREATE FUNCTION app.login_invitation(p_kind text, p_token text) RETURNS TABLE (kind text, email text, place text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH h AS (
    SELECT encode(sha256(convert_to(p_token, 'UTF8')), 'hex') AS hash
    WHERE p_token ~ '^[A-Za-z0-9_-]{20,100}$'
  )
  SELECT 'team'::text, lower(btrim(i.email)), coalesce(s.name, a.name)
  FROM h
  JOIN public.invitations i ON i.token_hash = h.hash
  JOIN public.agencies a ON a.id = i.agency_id
  LEFT JOIN public.sub_accounts s ON s.id = i.sub_account_id
  WHERE p_kind = 'team' AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
  UNION ALL
  SELECT 'super_admin'::text, lower(btrim(pi.email)), NULL::text
  FROM h
  JOIN public.platform_admin_invites pi ON pi.token_hash = h.hash
  WHERE p_kind = 'super_admin' AND pi.accepted_at IS NULL AND pi.revoked_at IS NULL AND pi.expires_at > now()
  LIMIT 1;
$$;
--> statement-breakpoint

DROP FUNCTION app.login_otp_issue(text, text, text, text, text, text, uuid);
--> statement-breakpoint
DROP FUNCTION app.login_otp_verify(uuid, text, uuid);
--> statement-breakpoint

-- As in 1479, plus purpose 'invite': only for the email of the pending invitation behind (p_invite_kind,
-- p_invite_token); the code is recorded (and sent) whether or not that email has an account yet.
CREATE FUNCTION app.login_otp_issue(p_channel text, p_purpose text, p_identifier text, p_ip_hash text, p_code_hash text, p_salt text, p_user uuid DEFAULT NULL,
  p_invite_kind text DEFAULT NULL, p_invite_token text DEFAULT NULL)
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
  IF p_channel IS NULL OR p_channel NOT IN ('email', 'whatsapp') OR p_purpose IS NULL OR p_purpose NOT IN ('login', 'verify_phone', 'invite') THEN
    RAISE EXCEPTION 'bad channel or purpose' USING ERRCODE = '22023';
  END IF;
  IF p_channel = 'email' THEN
    v_ident := lower(v_ident);
    IF length(v_ident) > 320 OR v_ident !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' THEN RAISE EXCEPTION 'bad email' USING ERRCODE = '22023'; END IF;
  ELSIF v_ident !~ '^\+[1-9][0-9]{7,14}$' THEN
    RAISE EXCEPTION 'bad phone number' USING ERRCODE = '22023';
  END IF;
  IF p_purpose = 'verify_phone' AND (p_channel <> 'whatsapp' OR p_user IS NULL) THEN RAISE EXCEPTION 'verify_phone needs a person and WhatsApp' USING ERRCODE = '22023'; END IF;
  -- An invitation's code: only for the email the pending invitation was sent to (the visitor holds its link).
  IF p_purpose = 'invite' AND (p_channel <> 'email' OR NOT EXISTS (
    SELECT 1 FROM app.login_invitation(p_invite_kind, p_invite_token) li WHERE li.email = v_ident
  )) THEN
    RAISE EXCEPTION 'no pending invitation for this email' USING ERRCODE = 'P0002';
  END IF;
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

-- As in 1479, plus purpose 'invite': the invitation must still be pending for the code's email, and a right code
-- answers 'ok' with the account's id, or null when the server still has to make the account for that email.
CREATE FUNCTION app.login_otp_verify(p_otp uuid, p_code_hash text, p_user uuid DEFAULT NULL, p_invite_kind text DEFAULT NULL, p_invite_token text DEFAULT NULL)
RETURNS TABLE (status text, user_id uuid, email text, attempts_left int)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  r public.login_otps;
  v_tries int;
  v_user uuid;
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
  -- An invitation's code works only while that invitation is still pending, for its own email.
  IF r.purpose = 'invite' AND NOT EXISTS (SELECT 1 FROM app.login_invitation(p_invite_kind, p_invite_token) li WHERE li.email = r.identifier) THEN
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
  -- A code for an address with no account never matches, except an invitation's (its account is made on sign-in).
  IF (r.user_id IS NULL AND r.purpose <> 'invite') OR coalesce(p_code_hash, '') <> r.code_hash THEN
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
  IF r.purpose = 'invite' THEN
    -- The account may have been made since the code was sent; none yet: user_id null, and the server makes it.
    v_user := coalesce(r.user_id, (SELECT u.id FROM auth.users u JOIN public.profiles p ON p.id = u.id
                                   WHERE lower(u.email) = r.identifier ORDER BY p.created_at LIMIT 1));
    RETURN QUERY SELECT 'ok'::text, v_user, r.identifier, 0;
    RETURN;
  END IF;
  RETURN QUERY SELECT 'ok'::text, r.user_id, (SELECT u.email::text FROM auth.users u WHERE u.id = r.user_id), 0;
END; $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.login_invitation(text, text), app.login_otp_issue(text, text, text, text, text, text, uuid, text, text),
  app.login_otp_verify(uuid, text, uuid, text, text) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.login_invitation(text, text), app.login_otp_issue(text, text, text, text, text, text, uuid, text, text),
  app.login_otp_verify(uuid, text, uuid, text, text) TO app_service;
