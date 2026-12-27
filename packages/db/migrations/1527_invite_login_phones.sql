-- Phone numbers on invitations (docs/ARCHITECTURE.md "Phone numbers on invitations"): everyone invited or given an
-- account can sign in with a WhatsApp code straight away. An invitation keeps the person's phone (E.164); accepting it,
-- or the server making the invited account, saves it as their sign-in number (login_phones) unless they already have one.
-- Additive: phone stays nullable and the old function signatures keep working, so the app deployed before this does too.
ALTER TABLE "invitations" ADD COLUMN "phone" text;--> statement-breakpoint
ALTER TABLE "platform_admin_invites" ADD COLUMN "phone" text;--> statement-breakpoint
ALTER TABLE "invitations" ADD CONSTRAINT "invitations_phone_check" CHECK ("invitations"."phone" ~ '^\+[1-9][0-9]{7,14}$');--> statement-breakpoint
ALTER TABLE "platform_admin_invites" ADD CONSTRAINT "platform_admin_invites_phone_check" CHECK ("platform_admin_invites"."phone" ~ '^\+[1-9][0-9]{7,14}$');
--> statement-breakpoint
-- ── Is the number free? ─────────────────────────────────────────────────────────────────
-- True when it's someone else's sign-in number. The person whose sign-in email is p_email may already have it.
CREATE FUNCTION app.login_phone_taken(p_phone text, p_email text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.login_phones lp JOIN auth.users u ON u.id = lp.user_id
    WHERE lp.phone = p_phone AND lower(coalesce(u.email, '')) <> lower(btrim(coalesce(p_email, '')))
  );
$$;
--> statement-breakpoint
-- Why an invitation of p_email can't use p_phone, for the person inviting; null when it can. A number is refused when it's
-- another account's sign-in number, or on another open invitation (agency, client account or super admin) for a different
-- email. One person invited to two places keeps one number on both. Internal.
CREATE FUNCTION app.invitation_phone_conflict(p_phone text, p_email text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_email text := lower(btrim(coalesce(p_email, '')));
BEGIN
  IF p_phone IS NULL THEN RETURN NULL; END IF;
  -- Two invitations made at the same moment can't both take one number.
  PERFORM pg_advisory_xact_lock(hashtext('invitation_phone:' || p_phone));
  IF app.login_phone_taken(p_phone, v_email) THEN RETURN 'This phone number is already used for sign-in by another account.'; END IF;
  IF EXISTS (SELECT 1 FROM public.invitations i
             WHERE i.phone = p_phone AND lower(btrim(i.email)) <> v_email AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now())
     OR EXISTS (SELECT 1 FROM public.platform_admin_invites i
             WHERE i.phone = p_phone AND i.email <> v_email AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()) THEN
    RETURN 'This phone number is already on another pending invitation.';
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
-- Checked when an invitation gets its phone, and again when an expired one is renewed (its number may have been taken since).
CREATE FUNCTION app.check_invitation_phone() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_problem text;
BEGIN
  IF NEW.phone IS NULL OR NEW.accepted_at IS NOT NULL OR NEW.revoked_at IS NOT NULL OR NEW.expires_at <= now() THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND NEW.phone IS NOT DISTINCT FROM OLD.phone AND OLD.expires_at > now() THEN RETURN NEW; END IF;
  v_problem := app.invitation_phone_conflict(NEW.phone, NEW.email);
  IF v_problem IS NOT NULL THEN RAISE EXCEPTION '%', v_problem USING ERRCODE = '22023'; END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE TRIGGER check_phone BEFORE INSERT OR UPDATE OF phone, expires_at ON public.invitations FOR EACH ROW EXECUTE FUNCTION app.check_invitation_phone();
--> statement-breakpoint
CREATE TRIGGER check_phone BEFORE INSERT OR UPDATE OF phone, expires_at ON public.platform_admin_invites FOR EACH ROW EXECUTE FUNCTION app.check_invitation_phone();
--> statement-breakpoint
-- A phone typed at a checkout, as an invitation's phone: E.164 or nothing, and nothing when another account or invitation
-- has it (a paid client's invitation never fails over a phone number). Internal.
CREATE FUNCTION app.checkout_invitation_phone(p_raw text, p_email text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_phone text := regexp_replace(coalesce(p_raw, ''), '[ ().-]', '', 'g');
BEGIN
  IF v_phone !~ '^\+[1-9][0-9]{7,14}$' OR app.invitation_phone_conflict(v_phone, p_email) IS NOT NULL THEN RETURN NULL; END IF;
  RETURN v_phone;
END; $$;
--> statement-breakpoint
-- ── Saving it ───────────────────────────────────────────────────────────────────────────
-- p_phone as a person's sign-in number, unless they have one or someone else took it meanwhile (accepting an invitation
-- never fails over it), and as their profile's phone if that's empty. Internal.
CREATE FUNCTION app.save_login_phone(p_user uuid, p_phone text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  -- Not for "Log in as": a sign-in number is the person's own to give.
  IF p_user IS NULL OR p_phone IS NULL OR p_phone !~ '^\+[1-9][0-9]{7,14}$' OR app.impersonator_id() IS NOT NULL THEN RETURN; END IF;
  INSERT INTO public.login_phones (user_id, phone) VALUES (p_user, p_phone) ON CONFLICT DO NOTHING;
  INSERT INTO public.user_preferences (user_id, prefs) VALUES (p_user, jsonb_build_object('phone', p_phone))
  ON CONFLICT (user_id) DO UPDATE SET prefs = coalesce(public.user_preferences.prefs, '{}'::jsonb) || jsonb_build_object('phone', p_phone)
  WHERE nullif(btrim(coalesce(public.user_preferences.prefs ->> 'phone', '')), '') IS NULL;
END; $$;
--> statement-breakpoint
-- The server just made the account a pending invitation was for (ensureInvitedAccount): its phone signs them in from now
-- on, also before they press Accept. app_service only.
CREATE FUNCTION app.save_invited_login_phone(p_kind text, p_token text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_hash text := encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex'); v_email text; v_phone text;
BEGIN
  IF p_kind = 'super_admin' THEN
    SELECT i.email, i.phone INTO v_email, v_phone FROM public.platform_admin_invites i
    WHERE i.token_hash = v_hash AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now();
  ELSE
    SELECT lower(btrim(i.email)), i.phone INTO v_email, v_phone FROM public.invitations i
    WHERE i.token_hash = v_hash AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now();
  END IF;
  IF v_phone IS NULL THEN RETURN; END IF;
  PERFORM app.save_login_phone((SELECT u.id FROM auth.users u WHERE lower(u.email) = v_email LIMIT 1), v_phone);
END; $$;
--> statement-breakpoint
-- The phone someone gave when they signed up themselves. app_service only: the server calls it for the account it just made,
-- or once that account's email is confirmed.
CREATE FUNCTION app.save_signup_login_phone(p_user uuid, p_phone text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = p_user AND p.kind = 'staff') THEN RETURN; END IF;
  PERFORM app.save_login_phone(p_user, p_phone);
END; $$;
--> statement-breakpoint
-- For the invitation page: the number the signed-in person will be able to sign in with once they accept, so they can
-- refuse if it isn't theirs. Only for the person invited, while the invitation is open; null when it won't be used (they
-- have another sign-in number, or someone else has this one).
CREATE FUNCTION app.invitation_sign_in_phone(p_kind text, p_token text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH h AS (SELECT encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex') AS hash),
  inv AS (
    SELECT i.email, i.phone FROM h JOIN public.invitations i ON i.token_hash = h.hash
    WHERE p_kind = 'team' AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
    UNION ALL
    SELECT i.email, i.phone FROM h JOIN public.platform_admin_invites i ON i.token_hash = h.hash
    WHERE p_kind = 'super_admin' AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
  )
  SELECT inv.phone FROM inv JOIN auth.users u ON u.id = auth.uid() AND lower(u.email) = lower(btrim(inv.email))
  WHERE inv.phone IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM public.login_phones lp WHERE (lp.user_id = u.id) <> (lp.phone = inv.phone))
  LIMIT 1;
$$;
--> statement-breakpoint
-- ── Accepting ───────────────────────────────────────────────────────────────────────────
-- As in 1426, plus the phone.
CREATE OR REPLACE FUNCTION app.accept_invitation(p_token text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_user uuid := auth.uid();
  v_email text;
  v_membership uuid;
  inv public.invitations%ROWTYPE;
BEGIN
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO inv FROM public.invitations
   WHERE token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'invitation not found' USING ERRCODE = 'P0002';
  END IF;
  IF inv.accepted_at IS NOT NULL THEN
    RAISE EXCEPTION 'invitation already used' USING ERRCODE = '22023';
  END IF;
  IF inv.revoked_at IS NOT NULL THEN
    RAISE EXCEPTION 'invitation revoked' USING ERRCODE = '22023';
  END IF;
  IF inv.expires_at < now() THEN
    RAISE EXCEPTION 'invitation expired' USING ERRCODE = '22023';
  END IF;

  SELECT u.email INTO v_email FROM auth.users u WHERE u.id = v_user;
  IF lower(coalesce(v_email, '')) <> lower(inv.email) THEN
    RAISE EXCEPTION 'invitation is for a different email' USING ERRCODE = '42501';
  END IF;

  IF inv.sub_account_id IS NULL THEN
    INSERT INTO public.agency_members (agency_id, user_id, role)
    VALUES (inv.agency_id, v_user, inv.agency_role)
    ON CONFLICT (agency_id, user_id) DO UPDATE SET role = EXCLUDED.role;
    -- An agency role picked in the invite (Agency manager, Agency staff or one of the agency's own): the agency-wide
    -- membership (every client account) takes it instead of Agency admin.
    IF inv.role_id IS NOT NULL AND inv.agency_role <> 'owner' AND app.role_fits(inv.role_id, inv.agency_id, NULL) THEN
      UPDATE public.memberships SET role_id = inv.role_id
      WHERE user_id = v_user AND agency_id = inv.agency_id AND sub_account_id IS NULL;
    END IF;
  ELSE
    INSERT INTO public.sub_account_members (sub_account_id, agency_id, user_id, role, modules)
    VALUES (inv.sub_account_id, inv.agency_id, v_user, inv.sub_account_role, inv.modules)
    ON CONFLICT (sub_account_id, user_id) DO UPDATE SET role = EXCLUDED.role, modules = EXCLUDED.modules;
    IF inv.membership_role IS NOT NULL THEN
      UPDATE public.memberships SET role_id = app.system_role_id(inv.membership_role)
      WHERE user_id = v_user AND sub_account_id = inv.sub_account_id;
    END IF;
    IF inv.role_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.roles r WHERE r.id = inv.role_id AND app.role_fits(r.id, inv.agency_id, inv.sub_account_id)) THEN
      UPDATE public.memberships SET role_id = inv.role_id, data_scope = coalesce(inv.data_scope, data_scope)
      WHERE user_id = v_user AND sub_account_id = inv.sub_account_id
      RETURNING id INTO v_membership;
      IF v_membership IS NOT NULL THEN
        DELETE FROM public.membership_overrides o WHERE o.membership_id = v_membership;
        INSERT INTO public.membership_overrides (membership_id, permission_key, effect)
        SELECT v_membership, p.key, 'allow' FROM public.permissions p
        WHERE p.level = 'sub_account' AND p.module = ANY (inv.modules) AND NOT p.is_sensitive
          AND NOT app.role_has(inv.role_id, inv.agency_id, p.module || '.view')
        UNION
        SELECT v_membership, rp.permission_key, 'deny' FROM app.role_keys(inv.role_id, inv.agency_id) AS rp(permission_key) JOIN public.permissions p ON p.key = rp.permission_key
        WHERE p.key = p.module || '.view' AND p.module <> ALL (inv.modules)
          AND p.module NOT IN ('dashboard', 'media', 'settings', 'users') -- not offered as module ticks in the invite
        ON CONFLICT DO NOTHING;
      END IF;
    END IF;
  END IF;

  -- The phone they were invited with signs them in from now on (unless they have a sign-in number already).
  PERFORM app.save_login_phone(v_user, inv.phone);
  UPDATE public.invitations SET accepted_at = now(), accepted_by = v_user WHERE id = inv.id;
  RETURN jsonb_build_object('agency_id', inv.agency_id, 'sub_account_id', inv.sub_account_id);
END;
$function$;
--> statement-breakpoint
-- As in 1416, plus the phone.
CREATE OR REPLACE FUNCTION app.accept_platform_invite(p_token text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_user uuid := auth.uid();
  v_email text;
  inv public.platform_admin_invites%ROWTYPE;
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'not signed in' USING ERRCODE = '42501'; END IF;
  SELECT * INTO inv FROM public.platform_admin_invites
   WHERE token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex') FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'invitation not found' USING ERRCODE = 'P0002'; END IF;
  IF inv.accepted_at IS NOT NULL THEN RAISE EXCEPTION 'This invitation has already been used.' USING ERRCODE = '22023'; END IF;
  IF inv.revoked_at IS NOT NULL THEN RAISE EXCEPTION 'This invitation was cancelled.' USING ERRCODE = '22023'; END IF;
  IF inv.expires_at < now() THEN RAISE EXCEPTION 'This invitation has expired.' USING ERRCODE = '22023'; END IF;
  SELECT u.email INTO v_email FROM auth.users u WHERE u.id = v_user;
  IF lower(coalesce(v_email, '')) <> inv.email THEN
    RAISE EXCEPTION 'invitation is for a different email' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = v_user AND p.kind = 'staff') THEN
    RAISE EXCEPTION 'invitation is for a team account' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.platform_admins (user_id, role) VALUES (v_user, 'owner')
  ON CONFLICT (user_id) DO UPDATE SET role = 'owner';
  PERFORM app.save_login_phone(v_user, inv.phone);
  UPDATE public.platform_admin_invites SET accepted_at = now(), accepted_by = v_user WHERE id = inv.id;
END $$;
--> statement-breakpoint
-- ── Super admins ────────────────────────────────────────────────────────────────────────
-- As in 1416 with the phone, which is required. The two-argument one stays for the app deployed before this.
CREATE FUNCTION app.platform_add_super_admin(p_email text, p_token text, p_phone text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_user uuid;
  v_kind text;
  v_id uuid;
  v_problem text;
BEGIN
  IF NOT app.is_platform_owner() THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' OR char_length(v_email) > 320 THEN
    RAISE EXCEPTION 'Enter a valid email address.' USING ERRCODE = '22023';
  END IF;
  IF coalesce(p_phone, '') !~ '^\+[1-9][0-9]{7,14}$' THEN
    RAISE EXCEPTION 'Enter their phone number with its country code, e.g. +91 98765 43210.' USING ERRCODE = '22023';
  END IF;
  SELECT p.id, p.kind INTO v_user, v_kind FROM public.profiles p WHERE lower(p.email) = v_email ORDER BY (p.kind = 'staff') DESC LIMIT 1;
  IF v_user IS NOT NULL AND v_kind <> 'staff' THEN
    RAISE EXCEPTION 'That email is a member portal login, not a team account. Use another email.' USING ERRCODE = '22023';
  END IF;
  IF v_user IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM public.platform_admins a WHERE a.user_id = v_user AND a.role = 'owner') THEN
      RAISE EXCEPTION 'They''re already a super admin.' USING ERRCODE = '22023';
    END IF;
    v_problem := app.invitation_phone_conflict(p_phone, v_email);
    IF v_problem IS NOT NULL THEN RAISE EXCEPTION '%', v_problem USING ERRCODE = '22023'; END IF;
    -- They have an account and accept nothing here, so the number goes on their profile only: it signs them in once they
    -- confirm it themselves (My profile → Sign-in & security).
    INSERT INTO public.user_preferences (user_id, prefs) VALUES (v_user, jsonb_build_object('phone', p_phone))
    ON CONFLICT (user_id) DO UPDATE SET prefs = coalesce(public.user_preferences.prefs, '{}'::jsonb) || jsonb_build_object('phone', p_phone)
    WHERE nullif(btrim(coalesce(public.user_preferences.prefs ->> 'phone', '')), '') IS NULL;
    INSERT INTO public.platform_admins (user_id, role) VALUES (v_user, 'owner')
    ON CONFLICT (user_id) DO UPDATE SET role = 'owner';
    UPDATE public.platform_admin_invites SET revoked_at = now() WHERE email = v_email AND accepted_at IS NULL AND revoked_at IS NULL;
    RETURN jsonb_build_object('status', 'added', 'user_id', v_user);
  END IF;
  IF char_length(coalesce(p_token, '')) < 20 THEN RAISE EXCEPTION 'bad token' USING ERRCODE = '22023'; END IF;
  UPDATE public.platform_admin_invites SET revoked_at = now() WHERE email = v_email AND accepted_at IS NULL AND revoked_at IS NULL;
  INSERT INTO public.platform_admin_invites (email, phone, token_hash, invited_by, expires_at)
  VALUES (v_email, p_phone, encode(sha256(convert_to(p_token, 'UTF8')), 'hex'), auth.uid(), now() + interval '7 days')
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('status', 'invited', 'invite_id', v_id, 'email', v_email);
END $$;
--> statement-breakpoint
DROP FUNCTION app.platform_super_admin_invites();
--> statement-breakpoint
CREATE FUNCTION app.platform_super_admin_invites() RETURNS TABLE (id uuid, email text, phone text, invited_by text, created_at timestamptz, expires_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.is_platform_owner() THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  RETURN QUERY
    SELECT i.id, i.email, i.phone, coalesce(nullif(btrim(p.full_name), ''), p.email), i.created_at, i.expires_at
    FROM public.platform_admin_invites i LEFT JOIN public.profiles p ON p.id = i.invited_by
    WHERE i.accepted_at IS NULL AND i.revoked_at IS NULL
    ORDER BY i.created_at DESC;
END $$;
--> statement-breakpoint
-- ── New client accounts ─────────────────────────────────────────────────────────────────
-- As in 0300, plus the owner's phone on their invitation.
DROP FUNCTION app.onboard_client_internal(uuid, text, text, text, uuid, uuid, text, text, text, text, text, uuid);
--> statement-breakpoint
CREATE FUNCTION app.onboard_client_internal(p_agency_id uuid, p_name text, p_timezone text, p_kind text, p_plan_id uuid, p_snapshot_id uuid,
  p_owner_email text, p_owner_name text, p_source text, p_source_ref text, p_token_hash text, p_actor uuid, p_owner_phone text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE prev record; v_email text := nullif(lower(trim(coalesce(p_owner_email, ''))), ''); v_snap uuid; v_sub uuid; v_pipeline uuid; v_inv uuid; v_onb uuid; v_limit int;
  v_checkout boolean := p_source = 'checkout';
BEGIN
  SELECT * INTO prev FROM public.client_onboardings WHERE agency_id = p_agency_id AND source = p_source AND source_ref = p_source_ref;
  IF FOUND THEN RETURN jsonb_build_object('status', prev.status, 'onboarding_id', prev.id, 'sub_account_id', prev.sub_account_id, 'invitation_id', prev.invitation_id, 'existing', true); END IF;
  IF p_kind NOT IN ('client', 'internal') OR length(trim(coalesce(p_name, ''))) < 2 OR length(p_name) > 100 THEN RAISE EXCEPTION 'invalid' USING ERRCODE = '22023'; END IF;
  IF p_plan_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.plans WHERE id = p_plan_id AND agency_id = p_agency_id AND level = 'sub_account') THEN
    RAISE EXCEPTION 'pick one of your client plans' USING ERRCODE = '22023';
  END IF;
  v_snap := coalesce(p_snapshot_id, (SELECT snapshot_id FROM public.plans WHERE id = p_plan_id));
  IF v_snap IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.snapshots WHERE id = v_snap AND agency_id = p_agency_id AND deleted_at IS NULL) THEN RAISE EXCEPTION 'pick one of your snapshots' USING ERRCODE = '22023'; END IF;
  IF v_email IS NOT NULL AND v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN RAISE EXCEPTION 'enter a valid owner email' USING ERRCODE = '22023'; END IF;

  -- After checkout, someone already in the agency (or already onboarded) never gets a second account.
  IF v_checkout AND v_email IS NOT NULL AND (
       EXISTS (SELECT 1 FROM auth.users u JOIN public.memberships m ON m.user_id = u.id WHERE lower(u.email) = v_email AND m.agency_id = p_agency_id)
    OR EXISTS (SELECT 1 FROM public.client_onboardings o WHERE o.agency_id = p_agency_id AND lower(o.owner_email) = v_email AND o.status = 'created')) THEN
    INSERT INTO public.client_onboardings (agency_id, source, source_ref, owner_email, owner_name, plan_id, snapshot_id, status, note, created_by)
    VALUES (p_agency_id, p_source, p_source_ref, v_email, p_owner_name, p_plan_id, v_snap, 'duplicate', 'This email already has an account in your agency, so no new account was created.', p_actor)
    RETURNING id INTO v_onb;
    RETURN jsonb_build_object('status', 'duplicate', 'onboarding_id', v_onb);
  END IF;

  v_limit := app.agency_sub_account_limit(p_agency_id);
  IF v_limit IS NOT NULL AND (SELECT count(*) FROM public.sub_accounts WHERE agency_id = p_agency_id AND deleted_at IS NULL) >= v_limit THEN
    IF NOT v_checkout THEN RAISE EXCEPTION 'your agency plan allows % client accounts', v_limit USING ERRCODE = '22023'; END IF;
    INSERT INTO public.client_onboardings (agency_id, source, source_ref, owner_email, owner_name, plan_id, snapshot_id, status, note, created_by)
    VALUES (p_agency_id, p_source, p_source_ref, v_email, p_owner_name, p_plan_id, v_snap, 'failed', format('Your agency plan allows %s client accounts. Upgrade, then create this account by hand.', v_limit), p_actor)
    RETURNING id INTO v_onb;
    RETURN jsonb_build_object('status', 'failed', 'onboarding_id', v_onb);
  END IF;

  INSERT INTO public.sub_accounts (agency_id, name, timezone, kind, plan_id)
  VALUES (p_agency_id, trim(p_name), coalesce(nullif(trim(coalesce(p_timezone, '')), ''), 'Asia/Kolkata'), p_kind, p_plan_id)
  RETURNING id INTO v_sub;
  IF v_snap IS NOT NULL THEN PERFORM app.apply_snapshot_internal(v_snap, v_sub, p_actor); END IF;
  IF NOT EXISTS (SELECT 1 FROM public.pipelines WHERE sub_account_id = v_sub) THEN
    INSERT INTO public.pipelines (agency_id, sub_account_id, name) VALUES (p_agency_id, v_sub, 'Sales pipeline') RETURNING id INTO v_pipeline;
    INSERT INTO public.pipeline_stages (agency_id, sub_account_id, pipeline_id, name, position)
    SELECT p_agency_id, v_sub, v_pipeline, s.name, s.pos - 1
    FROM unnest(ARRAY['New lead', 'Contacted', 'Qualified', 'Proposal sent', 'Negotiation']) WITH ORDINALITY s(name, pos);
  END IF;
  IF v_email IS NOT NULL AND p_token_hash IS NOT NULL THEN
    INSERT INTO public.invitations (agency_id, sub_account_id, email, phone, sub_account_role, membership_role, token_hash, invited_by, expires_at)
    VALUES (p_agency_id, v_sub, v_email, p_owner_phone, 'admin', 'sub_owner', p_token_hash, p_actor, now() + interval '7 days')
    RETURNING id INTO v_inv;
  END IF;
  INSERT INTO public.client_onboardings (agency_id, sub_account_id, source, source_ref, owner_email, owner_name, plan_id, snapshot_id, status, invitation_id, created_by)
  VALUES (p_agency_id, v_sub, p_source, p_source_ref, v_email, nullif(trim(coalesce(p_owner_name, '')), ''), p_plan_id, v_snap, 'created', v_inv, p_actor)
  RETURNING id INTO v_onb;
  RETURN jsonb_build_object('status', 'created', 'onboarding_id', v_onb, 'sub_account_id', v_sub, 'invitation_id', v_inv);
END; $$;
--> statement-breakpoint
-- As in 0101, with the owner's phone: an owner is invited with both their email and their phone, or not at all. The
-- nine-argument one stays for the app deployed before this.
CREATE FUNCTION app.onboard_client(p_agency_id uuid, p_name text, p_timezone text, p_kind text, p_plan_id uuid, p_snapshot_id uuid,
  p_owner_email text, p_owner_name text, p_token_hash text, p_owner_phone text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_phone text := nullif(btrim(coalesce(p_owner_phone, '')), '');
BEGIN
  IF NOT (app.is_platform_owner() OR app.can_agency(p_agency_id, 'sub_accounts.create')) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF (nullif(btrim(coalesce(p_owner_email, '')), '') IS NULL) <> (v_phone IS NULL) THEN
    RAISE EXCEPTION 'enter both the owner''s email and phone number' USING ERRCODE = '22023';
  END IF;
  IF v_phone !~ '^\+[1-9][0-9]{7,14}$' THEN RAISE EXCEPTION 'enter the owner''s phone number with its country code' USING ERRCODE = '22023'; END IF;
  RETURN app.onboard_client_internal(p_agency_id, p_name, p_timezone, p_kind, p_plan_id, p_snapshot_id, p_owner_email, p_owner_name,
    CASE WHEN p_snapshot_id IS NULL THEN 'manual' ELSE 'snapshot' END, gen_random_uuid()::text, p_token_hash, auth.uid(), v_phone);
END; $$;
--> statement-breakpoint
-- After a paid checkout, the invitation takes the phone the buyer gave there, when it's a valid free one. As in 1204.
CREATE OR REPLACE FUNCTION app.onboarding_issue_invite(p_order_id uuid, p_token_hash text)
RETURNS TABLE (email text, owner_name text, account_name text, agency_name text, app_domain text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE o record; v_inv uuid;
BEGIN
  SELECT * INTO o FROM public.client_onboardings c
  WHERE c.source = 'checkout' AND c.source_ref = p_order_id::text AND c.status = 'created' AND c.invitation_id IS NULL
    AND c.sub_account_id IS NOT NULL AND c.owner_email IS NOT NULL
  FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  INSERT INTO public.invitations (agency_id, sub_account_id, email, phone, sub_account_role, membership_role, token_hash, expires_at)
  VALUES (o.agency_id, o.sub_account_id, o.owner_email,
    app.checkout_invitation_phone((SELECT x.customer ->> 'phone' FROM public.orders x WHERE x.id = p_order_id), o.owner_email), 'admin', 'sub_owner', p_token_hash, now() + interval '7 days')
  RETURNING id INTO v_inv;
  UPDATE public.client_onboardings SET invitation_id = v_inv WHERE id = o.id;
  RETURN QUERY SELECT o.owner_email, o.owner_name, s.name, a.name,
    CASE WHEN a.branding ->> 'appDomainStatus' = 'active' THEN nullif(a.branding ->> 'appDomain', '') END FROM public.sub_accounts s JOIN public.agencies a ON a.id = s.agency_id WHERE s.id = o.sub_account_id;
END; $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.subscription_onboarding_invite(p_subscription_id uuid, p_token_hash text)
RETURNS TABLE (email text, owner_name text, account_name text, agency_name text, app_domain text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE o record; v_inv uuid;
BEGIN
  SELECT * INTO o FROM public.client_onboardings c
  WHERE c.source = 'checkout' AND c.source_ref = 'subscription:' || p_subscription_id::text AND c.status = 'created' AND c.invitation_id IS NULL
    AND c.sub_account_id IS NOT NULL AND c.owner_email IS NOT NULL
  FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  INSERT INTO public.invitations (agency_id, sub_account_id, email, phone, sub_account_role, membership_role, token_hash, expires_at)
  VALUES (o.agency_id, o.sub_account_id, o.owner_email,
    app.checkout_invitation_phone((SELECT x.customer ->> 'phone' FROM public.subscriptions x WHERE x.id = p_subscription_id), o.owner_email), 'admin', 'sub_owner', p_token_hash, now() + interval '7 days')
  RETURNING id INTO v_inv;
  UPDATE public.client_onboardings SET invitation_id = v_inv WHERE id = o.id;
  RETURN QUERY SELECT o.owner_email, o.owner_name, s.name, a.name,
    CASE WHEN a.branding ->> 'appDomainStatus' = 'active' THEN nullif(a.branding ->> 'appDomain', '') END FROM public.sub_accounts s JOIN public.agencies a ON a.id = s.agency_id WHERE s.id = o.sub_account_id;
END; $$;
--> statement-breakpoint
-- ── Rights ──────────────────────────────────────────────────────────────────────────────
REVOKE ALL ON FUNCTION app.login_phone_taken(text, text), app.invitation_phone_conflict(text, text), app.check_invitation_phone(), app.checkout_invitation_phone(text, text),
  app.save_login_phone(uuid, text), app.save_invited_login_phone(text, text), app.save_signup_login_phone(uuid, text), app.invitation_sign_in_phone(text, text),
  app.platform_add_super_admin(text, text, text), app.platform_super_admin_invites(),
  app.onboard_client_internal(uuid, text, text, text, uuid, uuid, text, text, text, text, text, uuid, text),
  app.onboard_client(uuid, text, text, text, uuid, uuid, text, text, text, text) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.login_phone_taken(text, text), app.save_invited_login_phone(text, text), app.save_signup_login_phone(uuid, text) TO app_service;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.invitation_sign_in_phone(text, text), app.platform_add_super_admin(text, text, text), app.platform_super_admin_invites(),
  app.onboard_client(uuid, text, text, text, uuid, uuid, text, text, text, text) TO authenticated;
