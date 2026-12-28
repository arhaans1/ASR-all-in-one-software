-- People added to a team are on it straight away, without accepting an invitation (docs/ARCHITECTURE.md "Adding people").
-- Additive: no table changes. Adding someone still writes an invitations row as the person adding them (same RLS, seats,
-- role and rank checks), and that row is used up at once. Links sent before this keep working (app.accept_invitation).

-- What an invitation gives, applied to a person: the body app.accept_invitation had in 1527, word for word. Internal.
CREATE FUNCTION app.apply_invitation(p_invitation uuid, p_user uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_membership uuid;
  inv public.invitations%ROWTYPE;
BEGIN
  SELECT * INTO STRICT inv FROM public.invitations WHERE id = p_invitation;
  IF inv.sub_account_id IS NULL THEN
    INSERT INTO public.agency_members (agency_id, user_id, role)
    VALUES (inv.agency_id, p_user, inv.agency_role)
    ON CONFLICT (agency_id, user_id) DO UPDATE SET role = EXCLUDED.role;
    -- An agency role picked in the invite (Agency manager, Agency staff or one of the agency's own): the agency-wide
    -- membership (every client account) takes it instead of Agency admin.
    IF inv.role_id IS NOT NULL AND inv.agency_role <> 'owner' AND app.role_fits(inv.role_id, inv.agency_id, NULL) THEN
      UPDATE public.memberships SET role_id = inv.role_id
      WHERE user_id = p_user AND agency_id = inv.agency_id AND sub_account_id IS NULL;
    END IF;
  ELSE
    INSERT INTO public.sub_account_members (sub_account_id, agency_id, user_id, role, modules)
    VALUES (inv.sub_account_id, inv.agency_id, p_user, inv.sub_account_role, inv.modules)
    ON CONFLICT (sub_account_id, user_id) DO UPDATE SET role = EXCLUDED.role, modules = EXCLUDED.modules;
    IF inv.membership_role IS NOT NULL THEN
      UPDATE public.memberships SET role_id = app.system_role_id(inv.membership_role)
      WHERE user_id = p_user AND sub_account_id = inv.sub_account_id;
    END IF;
    IF inv.role_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.roles r WHERE r.id = inv.role_id AND app.role_fits(r.id, inv.agency_id, inv.sub_account_id)) THEN
      UPDATE public.memberships SET role_id = inv.role_id, data_scope = coalesce(inv.data_scope, data_scope)
      WHERE user_id = p_user AND sub_account_id = inv.sub_account_id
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
END; $$;
--> statement-breakpoint
-- As in 1527, with the part above in its own function.
CREATE OR REPLACE FUNCTION app.accept_invitation(p_token text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_user uuid := auth.uid();
  v_email text;
  inv public.invitations%ROWTYPE;
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'not signed in' USING ERRCODE = '42501'; END IF;
  SELECT * INTO inv FROM public.invitations
   WHERE token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex') FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'invitation not found' USING ERRCODE = 'P0002'; END IF;
  IF inv.accepted_at IS NOT NULL THEN RAISE EXCEPTION 'invitation already used' USING ERRCODE = '22023'; END IF;
  IF inv.revoked_at IS NOT NULL THEN RAISE EXCEPTION 'invitation revoked' USING ERRCODE = '22023'; END IF;
  IF inv.expires_at < now() THEN RAISE EXCEPTION 'invitation expired' USING ERRCODE = '22023'; END IF;
  SELECT u.email INTO v_email FROM auth.users u WHERE u.id = v_user;
  IF lower(coalesce(v_email, '')) <> lower(inv.email) THEN
    RAISE EXCEPTION 'invitation is for a different email' USING ERRCODE = '42501';
  END IF;
  PERFORM app.apply_invitation(inv.id, v_user);
  -- The phone they were invited with signs them in from now on (unless they have a sign-in number already).
  PERFORM app.save_login_phone(v_user, inv.phone);
  UPDATE public.invitations SET accepted_at = now(), accepted_by = v_user WHERE id = inv.id;
  RETURN jsonb_build_object('agency_id', inv.agency_id, 'sub_account_id', inv.sub_account_id);
END; $$;
--> statement-breakpoint
-- A phone number never stops someone being added: one that's another account's sign-in number, or on someone else's open
-- invitation, is left off a new invitation. Renewing an old invitation and inviting a super admin still say so.
CREATE OR REPLACE FUNCTION app.check_invitation_phone() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_problem text;
BEGIN
  IF NEW.phone IS NULL OR NEW.accepted_at IS NOT NULL OR NEW.revoked_at IS NOT NULL OR NEW.expires_at <= now() THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND NEW.phone IS NOT DISTINCT FROM OLD.phone AND OLD.expires_at > now() THEN RETURN NEW; END IF;
  v_problem := app.invitation_phone_conflict(NEW.phone, NEW.email);
  IF v_problem IS NOT NULL THEN
    IF TG_OP = 'INSERT' AND TG_TABLE_NAME = 'invitations' THEN
      NEW.phone := NULL;
      RETURN NEW;
    END IF;
    RAISE EXCEPTION '%', v_problem USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
-- The person who just made an invitation puts its person on the team, once they have an account. They must be the inviter
-- and the invitation new (15 minutes): older ones are for the invited person to accept. Answers 'active', 'no_account',
-- 'not_staff' (a member portal's login) or 'already' (on this team, whose role this never changes); only 'active' did
-- anything. Other open invitations of the same person to the same team are used up with it.
CREATE FUNCTION app.activate_invitation(p_token text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_user uuid;
  v_kind text;
  inv public.invitations%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'not signed in' USING ERRCODE = '42501'; END IF;
  SELECT * INTO inv FROM public.invitations
   WHERE token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex') FOR UPDATE;
  IF NOT FOUND OR inv.invited_by IS DISTINCT FROM auth.uid() OR inv.accepted_at IS NOT NULL OR inv.revoked_at IS NOT NULL
     OR inv.expires_at <= now() OR inv.created_at < now() - interval '15 minutes' THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  SELECT u.id, p.kind INTO v_user, v_kind FROM auth.users u JOIN public.profiles p ON p.id = u.id
   WHERE lower(u.email) = lower(btrim(inv.email)) LIMIT 1;
  IF v_user IS NULL THEN RETURN 'no_account'; END IF;
  IF v_kind <> 'staff' THEN RETURN 'not_staff'; END IF;
  IF (CASE WHEN inv.sub_account_id IS NULL
       THEN EXISTS (SELECT 1 FROM public.agency_members m WHERE m.agency_id = inv.agency_id AND m.user_id = v_user)
       ELSE EXISTS (SELECT 1 FROM public.sub_account_members m WHERE m.sub_account_id = inv.sub_account_id AND m.user_id = v_user) END) THEN
    RETURN 'already';
  END IF;
  PERFORM app.apply_invitation(inv.id, v_user);
  UPDATE public.invitations i SET accepted_at = now(), accepted_by = v_user
   WHERE i.id = inv.id
      OR (lower(btrim(i.email)) = lower(btrim(inv.email)) AND i.agency_id = inv.agency_id AND i.sub_account_id IS NOT DISTINCT FROM inv.sub_account_id
          AND i.accepted_at IS NULL AND i.revoked_at IS NULL);
  RETURN 'active';
END; $$;
--> statement-breakpoint
-- A phone number the person adding someone typed, for an account that isn't theirs to speak for. Nobody confirmed it, and
-- whoever holds a sign-in number can sign in as that person. So it becomes the sign-in number only of an account nobody has
-- used (p_unused); anyone else confirms it themselves (My profile). On their profile, where "Notify team" sends, it goes
-- when that's empty, unless they also work in another agency or are platform staff. Answers 'linked', 'taken' (someone
-- else signs in with it) or 'unconfirmed'. Internal.
CREATE FUNCTION app.save_typed_phone(p_user uuid, p_agency uuid, p_phone text, p_unused boolean) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_phone IS NULL OR p_phone !~ '^\+[1-9][0-9]{7,14}$' THEN RETURN 'unconfirmed'; END IF;
  IF p_unused THEN
    PERFORM app.save_login_phone(p_user, p_phone);
  ELSIF NOT EXISTS (SELECT 1 FROM public.platform_admins a WHERE a.user_id = p_user)
    AND NOT EXISTS (SELECT 1 FROM public.agency_members m WHERE m.user_id = p_user AND m.agency_id <> p_agency)
    AND NOT EXISTS (SELECT 1 FROM public.memberships m WHERE m.user_id = p_user AND m.agency_id <> p_agency) THEN
    INSERT INTO public.user_preferences (user_id, prefs) VALUES (p_user, jsonb_build_object('phone', p_phone))
    ON CONFLICT (user_id) DO UPDATE SET prefs = coalesce(public.user_preferences.prefs, '{}'::jsonb) || jsonb_build_object('phone', p_phone)
    WHERE nullif(btrim(coalesce(public.user_preferences.prefs ->> 'phone', '')), '') IS NULL;
  END IF;
  RETURN coalesce((SELECT CASE WHEN lp.user_id = p_user THEN 'linked' ELSE 'taken' END FROM public.login_phones lp WHERE lp.phone = p_phone), 'unconfirmed');
END; $$;
--> statement-breakpoint
-- After activate_invitation: the added person's name (only where they have none) and phone. app_service only. "Unused" is
-- an account never signed in to, and on no team but the one it was just added to.
CREATE FUNCTION app.finish_added_user(p_token text, p_name text, p_phone text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  inv public.invitations%ROWTYPE;
  v_name text := left(nullif(btrim(coalesce(p_name, '')), ''), 120);
BEGIN
  SELECT * INTO inv FROM public.invitations
   WHERE token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex')
     AND accepted_by IS NOT NULL AND accepted_at > now() - interval '15 minutes';
  IF NOT FOUND THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF v_name IS NOT NULL THEN
    UPDATE public.profiles SET full_name = v_name WHERE id = inv.accepted_by AND nullif(btrim(coalesce(full_name, '')), '') IS NULL;
  END IF;
  RETURN app.save_typed_phone(inv.accepted_by, inv.agency_id, p_phone,
    EXISTS (SELECT 1 FROM auth.users u WHERE u.id = inv.accepted_by AND u.last_sign_in_at IS NULL)
    AND NOT EXISTS (SELECT 1 FROM public.platform_admins a WHERE a.user_id = inv.accepted_by)
    AND NOT EXISTS (SELECT 1 FROM public.agency_members m WHERE m.user_id = inv.accepted_by AND (inv.sub_account_id IS NOT NULL OR m.agency_id <> inv.agency_id))
    AND NOT EXISTS (SELECT 1 FROM public.sub_account_members m WHERE m.user_id = inv.accepted_by AND m.sub_account_id IS DISTINCT FROM inv.sub_account_id));
END; $$;
--> statement-breakpoint
-- ── Invitations sent before this, not accepted yet ──────────────────────────────────────
-- The people behind them get in without their link: when they sign in, and all at once from the super admin's page
-- (docs/ARCHITECTURE.md "Invitations not accepted yet"). Super admin invitations are left out: those are accepted.
-- app_service only, all three.

-- The email an open team invitation is for, by that email or by the phone it was sent with; null when there is none.
CREATE FUNCTION app.open_invitation_email(p_channel text, p_identifier text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT lower(btrim(i.email)) FROM public.invitations i
  WHERE CASE WHEN p_channel = 'whatsapp' THEN i.phone = p_identifier ELSE lower(btrim(i.email)) = lower(btrim(p_identifier)) END
    AND i.accepted_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > now()
  ORDER BY i.created_at DESC LIMIT 1;
$$;
--> statement-breakpoint
-- Everyone with an open invitation, after p_after in the alphabet: what the super admin's page goes through. Links past
-- their 7 days only when asked for. Not emails that are a member portal's login.
CREATE FUNCTION app.open_invitation_emails(p_expired boolean, p_after text, p_limit int) RETURNS TABLE (email text, expired boolean, total bigint)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT x.e, x.old, count(*) OVER () FROM (
    SELECT lower(btrim(i.email)) AS e, bool_and(i.expires_at <= now()) AS old FROM public.invitations i
    WHERE i.accepted_at IS NULL AND i.revoked_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM public.profiles p WHERE lower(p.email) = lower(btrim(i.email)) AND p.kind <> 'staff')
    GROUP BY 1) x
  WHERE (p_expired OR NOT x.old) AND x.e > coalesce(p_after, '')
  ORDER BY x.e LIMIT least(greatest(p_limit, 0), 500);
$$;
--> statement-breakpoint
-- Puts the account with this email on every team it has an open invitation to, and uses those invitations up. Nothing to
-- do is fine, so it can run again and again. Someone already on a team keeps their role there. The phone follows
-- save_typed_phone; an account made after the invitation, in the last 10 minutes, counts as unused too (Continue with
-- Google makes it and signs in at once). Answers how many teams they were put on.
CREATE FUNCTION app.activate_open_invitations(p_email text, p_expired boolean) RETURNS int
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_user uuid;
  v_signed_in timestamptz;
  v_created timestamptz;
  v_free boolean;
  v_teams int := 0;
  inv public.invitations%ROWTYPE;
BEGIN
  SELECT u.id, u.last_sign_in_at, u.created_at INTO v_user, v_signed_in, v_created
  FROM auth.users u JOIN public.profiles p ON p.id = u.id WHERE lower(u.email) = v_email AND p.kind = 'staff' LIMIT 1;
  IF v_user IS NULL THEN RETURN 0; END IF;
  v_free := NOT EXISTS (SELECT 1 FROM public.platform_admins a WHERE a.user_id = v_user)
    AND NOT EXISTS (SELECT 1 FROM public.agency_members m WHERE m.user_id = v_user)
    AND NOT EXISTS (SELECT 1 FROM public.sub_account_members m WHERE m.user_id = v_user);
  -- The newest first: it decides the role when there are several to one team.
  FOR inv IN SELECT * FROM public.invitations i WHERE lower(btrim(i.email)) = v_email AND i.accepted_at IS NULL AND i.revoked_at IS NULL
               AND (p_expired OR i.expires_at > now()) ORDER BY i.created_at DESC FOR UPDATE LOOP
    IF NOT (CASE WHEN inv.sub_account_id IS NULL
         THEN EXISTS (SELECT 1 FROM public.agency_members m WHERE m.agency_id = inv.agency_id AND m.user_id = v_user)
         ELSE EXISTS (SELECT 1 FROM public.sub_account_members m WHERE m.sub_account_id = inv.sub_account_id AND m.user_id = v_user) END) THEN
      PERFORM app.apply_invitation(inv.id, v_user);
      v_teams := v_teams + 1;
    END IF;
    UPDATE public.invitations SET accepted_at = now(), accepted_by = v_user WHERE id = inv.id;
    UPDATE public.profiles p SET full_name = left(btrim(o.owner_name), 120) FROM public.client_onboardings o
     WHERE p.id = v_user AND nullif(btrim(coalesce(p.full_name, '')), '') IS NULL AND o.invitation_id = inv.id AND nullif(btrim(coalesce(o.owner_name, '')), '') IS NOT NULL;
    PERFORM app.save_typed_phone(v_user, inv.agency_id, inv.phone,
      v_free AND (v_signed_in IS NULL OR (v_created >= inv.created_at AND v_created > now() - interval '10 minutes')));
  END LOOP;
  RETURN v_teams;
END; $$;
--> statement-breakpoint
-- The email of the person an invitation link already put on its team, for /login; null for any other link.
CREATE FUNCTION app.used_invitation_email(p_token text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT lower(btrim(i.email)) FROM public.invitations i
  WHERE i.token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex') AND i.accepted_by IS NOT NULL;
$$;
--> statement-breakpoint
-- As in 0103, plus the check on people who also work in another agency.
CREATE OR REPLACE FUNCTION app.start_impersonation(p_sub_account_id uuid, p_target_user_id uuid, p_reason text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_agency uuid; v_target_rank int; v_id uuid;
BEGIN
  SELECT agency_id INTO v_agency FROM public.sub_accounts WHERE id = p_sub_account_id;
  IF v_agency IS NULL OR NOT app.can(p_sub_account_id, 'users.impersonate') THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF p_target_user_id = auth.uid() OR EXISTS (SELECT 1 FROM public.platform_admins WHERE user_id = p_target_user_id) THEN
    RAISE EXCEPTION 'you can''t log in as this person' USING ERRCODE = '42501';
  END IF;
  SELECT max(r.rank) INTO v_target_rank FROM public.memberships m JOIN public.roles r ON r.id = m.role_id
  WHERE m.user_id = p_target_user_id AND m.agency_id = v_agency AND m.status = 'active' AND (m.sub_account_id = p_sub_account_id OR m.sub_account_id IS NULL);
  IF v_target_rank IS NULL OR NOT EXISTS (SELECT 1 FROM public.memberships m WHERE m.user_id = p_target_user_id AND m.sub_account_id = p_sub_account_id AND m.status = 'active') THEN
    RAISE EXCEPTION 'they''re not on this account''s team' USING ERRCODE = '22023';
  END IF;
  IF v_target_rank >= app.actor_rank(v_agency, p_sub_account_id) THEN RAISE EXCEPTION 'you can only log in as someone below your role' USING ERRCODE = '42501'; END IF;
  -- The session carries every right the person has, so not for someone who also works in another agency (unless you own
  -- that one too): people are added to a team without having to accept.
  IF EXISTS (SELECT 1 FROM (
      SELECT m.agency_id FROM public.memberships m WHERE m.user_id = p_target_user_id AND m.status = 'active'
      UNION SELECT am.agency_id FROM public.agency_members am WHERE am.user_id = p_target_user_id) x
    WHERE x.agency_id <> v_agency AND NOT coalesce(app.is_agency_owner(x.agency_id), false)) THEN
    RAISE EXCEPTION 'you can''t log in as someone who also works in another agency' USING ERRCODE = '42501';
  END IF;
  -- One live session per person.
  UPDATE public.impersonation_sessions SET ended_at = now(), ended_reason = 'replaced' WHERE impersonator_user_id = auth.uid() AND ended_at IS NULL;
  INSERT INTO public.impersonation_sessions (agency_id, sub_account_id, impersonator_user_id, target_user_id, reason, expires_at)
  VALUES (v_agency, p_sub_account_id, auth.uid(), p_target_user_id, nullif(left(trim(coalesce(p_reason, '')), 500), ''), now() + interval '1 hour')
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint
-- My profile's one phone number: the person's own, for their team and for WhatsApp sign-in codes, always saved together
-- ('' or null clears both). Answers 'linked', 'removed' or 'taken' (someone else signs in with it: nothing is changed).
-- Never while someone is viewing as them with "Log in as".
CREATE FUNCTION app.save_my_phone(p_phone text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_user uuid := auth.uid(); v_phone text := btrim(coalesce(p_phone, ''));
BEGIN
  IF v_user IS NULL THEN RAISE EXCEPTION 'not signed in' USING ERRCODE = '42501'; END IF;
  IF app.impersonator_id() IS NOT NULL THEN RAISE EXCEPTION 'they change their own sign-in' USING ERRCODE = '42501'; END IF;
  IF v_phone = '' THEN
    DELETE FROM public.login_phones lp WHERE lp.user_id = v_user;
  ELSE
    IF v_phone !~ '^\+[1-9][0-9]{7,14}$' THEN RAISE EXCEPTION 'invalid phone' USING ERRCODE = '22023'; END IF;
    BEGIN
      INSERT INTO public.login_phones AS lp (user_id, phone) VALUES (v_user, v_phone)
      ON CONFLICT (user_id) DO UPDATE SET phone = EXCLUDED.phone, verified_at = now() WHERE lp.phone <> EXCLUDED.phone;
    EXCEPTION WHEN unique_violation THEN
      RETURN 'taken';
    END;
  END IF;
  INSERT INTO public.user_preferences (user_id, prefs) VALUES (v_user, jsonb_build_object('phone', v_phone))
  ON CONFLICT (user_id) DO UPDATE SET prefs = coalesce(public.user_preferences.prefs, '{}'::jsonb) || jsonb_build_object('phone', v_phone);
  RETURN CASE WHEN v_phone = '' THEN 'removed' ELSE 'linked' END;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.save_my_phone(text), app.apply_invitation(uuid, uuid), app.activate_invitation(text), app.finish_added_user(text, text, text),
  app.save_typed_phone(uuid, uuid, text, boolean), app.open_invitation_email(text, text), app.open_invitation_emails(boolean, text, int),
  app.activate_open_invitations(text, boolean), app.used_invitation_email(text) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.activate_invitation(text), app.save_my_phone(text) TO authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.finish_added_user(text, text, text), app.open_invitation_email(text, text), app.open_invitation_emails(boolean, text, int),
  app.activate_open_invitations(text, boolean), app.used_invitation_email(text) TO app_service;
