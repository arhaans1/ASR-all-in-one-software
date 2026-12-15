-- Agency team editing and the Super admins page (docs/HIERARCHY.md "Agency team" and "Super admins").

-- 1. Super admin invitations: platform records, read and written only through the functions below.
ALTER TABLE public.platform_admin_invites ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.platform_admin_invites FROM anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.platform_admin_invites FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint

-- 2. The platform always keeps at least one super admin (platform_admins role owner), like an agency keeps an owner.
CREATE FUNCTION app.ensure_platform_has_owner() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF OLD.role = 'owner' AND NOT EXISTS (SELECT 1 FROM public.platform_admins a WHERE a.role = 'owner') THEN
    RAISE EXCEPTION 'The platform must keep at least one super admin.' USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.ensure_platform_has_owner() FROM public, authenticated;
--> statement-breakpoint
CREATE TRIGGER platform_admins_keep_owner AFTER UPDATE OF role OR DELETE ON public.platform_admins
FOR EACH ROW EXECUTE FUNCTION app.ensure_platform_has_owner();
--> statement-breakpoint

-- 3. Super admins: listed, added and removed by super admins only.
CREATE FUNCTION app.platform_super_admins() RETURNS TABLE (user_id uuid, name text, email text, added_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.is_platform_owner() THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  RETURN QUERY
    SELECT a.user_id, nullif(btrim(p.full_name), ''), p.email, a.created_at
    FROM public.platform_admins a JOIN public.profiles p ON p.id = a.user_id
    WHERE a.role = 'owner'
    ORDER BY a.created_at, p.email;
END $$;
--> statement-breakpoint
CREATE FUNCTION app.platform_super_admin_invites() RETURNS TABLE (id uuid, email text, invited_by text, created_at timestamptz, expires_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.is_platform_owner() THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  RETURN QUERY
    SELECT i.id, i.email, coalesce(nullif(btrim(p.full_name), ''), p.email), i.created_at, i.expires_at
    FROM public.platform_admin_invites i LEFT JOIN public.profiles p ON p.id = i.invited_by
    WHERE i.accepted_at IS NULL AND i.revoked_at IS NULL
    ORDER BY i.created_at DESC;
END $$;
--> statement-breakpoint
-- Someone with a team account (kind staff) becomes a super admin straight away; anyone else gets an invitation
-- (p_token is the link's secret, made by the app; only its hash is kept). Returns {status: 'added' | 'invited', ...}.
CREATE FUNCTION app.platform_add_super_admin(p_email text, p_token text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_user uuid;
  v_kind text;
  v_id uuid;
BEGIN
  IF NOT app.is_platform_owner() THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' OR char_length(v_email) > 320 THEN
    RAISE EXCEPTION 'Enter a valid email address.' USING ERRCODE = '22023';
  END IF;
  SELECT p.id, p.kind INTO v_user, v_kind FROM public.profiles p WHERE lower(p.email) = v_email ORDER BY (p.kind = 'staff') DESC LIMIT 1;
  IF v_user IS NOT NULL AND v_kind <> 'staff' THEN
    RAISE EXCEPTION 'That email is a member portal login, not a team account. Use another email.' USING ERRCODE = '22023';
  END IF;
  IF v_user IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM public.platform_admins a WHERE a.user_id = v_user AND a.role = 'owner') THEN
      RAISE EXCEPTION 'They''re already a super admin.' USING ERRCODE = '22023';
    END IF;
    INSERT INTO public.platform_admins (user_id, role) VALUES (v_user, 'owner')
    ON CONFLICT (user_id) DO UPDATE SET role = 'owner';
    UPDATE public.platform_admin_invites SET revoked_at = now() WHERE email = v_email AND accepted_at IS NULL AND revoked_at IS NULL;
    RETURN jsonb_build_object('status', 'added', 'user_id', v_user);
  END IF;
  IF char_length(coalesce(p_token, '')) < 20 THEN RAISE EXCEPTION 'bad token' USING ERRCODE = '22023'; END IF;
  UPDATE public.platform_admin_invites SET revoked_at = now() WHERE email = v_email AND accepted_at IS NULL AND revoked_at IS NULL;
  INSERT INTO public.platform_admin_invites (email, token_hash, invited_by, expires_at)
  VALUES (v_email, encode(sha256(convert_to(p_token, 'UTF8')), 'hex'), auth.uid(), now() + interval '7 days')
  RETURNING id INTO v_id;
  RETURN jsonb_build_object('status', 'invited', 'invite_id', v_id, 'email', v_email);
END $$;
--> statement-breakpoint
-- A new link for an open invitation (the old one stops working); returns the email to send it to.
CREATE FUNCTION app.platform_renew_super_admin_invite(p_id uuid, p_token text) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_email text;
BEGIN
  IF NOT app.is_platform_owner() THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF char_length(coalesce(p_token, '')) < 20 THEN RAISE EXCEPTION 'bad token' USING ERRCODE = '22023'; END IF;
  UPDATE public.platform_admin_invites
     SET token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex'), expires_at = now() + interval '7 days'
   WHERE id = p_id AND accepted_at IS NULL AND revoked_at IS NULL
  RETURNING email INTO v_email;
  IF v_email IS NULL THEN RAISE EXCEPTION 'That invitation isn''t open any more.' USING ERRCODE = '22023'; END IF;
  RETURN v_email;
END $$;
--> statement-breakpoint
CREATE FUNCTION app.platform_cancel_super_admin_invite(p_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.is_platform_owner() THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  UPDATE public.platform_admin_invites SET revoked_at = now() WHERE id = p_id AND accepted_at IS NULL AND revoked_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'That invitation isn''t open any more.' USING ERRCODE = '22023'; END IF;
END $$;
--> statement-breakpoint
-- Removes a super admin (also yourself); the trigger above keeps the last one.
CREATE FUNCTION app.platform_remove_super_admin(p_user_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.is_platform_owner() THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  DELETE FROM public.platform_admins WHERE user_id = p_user_id AND role = 'owner';
  IF NOT FOUND THEN RAISE EXCEPTION 'They aren''t a super admin.' USING ERRCODE = '22023'; END IF;
  UPDATE public.support_threads SET assigned_to = NULL WHERE assigned_to = p_user_id AND status <> 'solved';
  DELETE FROM public.support_notifications WHERE staff_id = p_user_id;
END $$;
--> statement-breakpoint
-- The invitation page: what the link is for (never the token hash), for the signed-in person.
CREATE FUNCTION app.platform_invite_preview(p_token text) RETURNS TABLE (email text, invited_by text, status text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'not signed in' USING ERRCODE = '42501'; END IF;
  RETURN QUERY
    SELECT i.email, coalesce(nullif(btrim(p.full_name), ''), p.email),
      CASE WHEN i.accepted_at IS NOT NULL THEN 'accepted' WHEN i.revoked_at IS NOT NULL THEN 'revoked'
           WHEN i.expires_at < now() THEN 'expired' ELSE 'pending' END
    FROM public.platform_admin_invites i LEFT JOIN public.profiles p ON p.id = i.invited_by
    WHERE i.token_hash = encode(sha256(convert_to(coalesce(p_token, ''), 'UTF8')), 'hex');
END $$;
--> statement-breakpoint
-- Accepting: only the signed-in person whose (confirmed) sign-in email is the invited one, with a team account.
CREATE FUNCTION app.accept_platform_invite(p_token text) RETURNS void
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
  UPDATE public.platform_admin_invites SET accepted_at = now(), accepted_by = v_user WHERE id = inv.id;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.platform_super_admins(), app.platform_super_admin_invites(), app.platform_add_super_admin(text, text),
  app.platform_renew_super_admin_invite(uuid, text), app.platform_cancel_super_admin_invite(uuid), app.platform_remove_super_admin(uuid),
  app.platform_invite_preview(text), app.accept_platform_invite(text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.platform_super_admins(), app.platform_super_admin_invites(), app.platform_add_super_admin(text, text),
  app.platform_renew_super_admin_invite(uuid, text), app.platform_cancel_super_admin_invite(uuid), app.platform_remove_super_admin(uuid),
  app.platform_invite_preview(text), app.accept_platform_invite(text) TO authenticated;
--> statement-breakpoint

-- 4. Agency owners rename someone on their team (profiles stay writable only by their own person otherwise).
CREATE FUNCTION app.agency_set_member_name(p_agency_id uuid, p_user_id uuid, p_name text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_name text := btrim(coalesce(p_name, ''));
BEGIN
  IF NOT app.is_agency_owner(p_agency_id) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF char_length(v_name) NOT BETWEEN 1 AND 120 THEN RAISE EXCEPTION 'Enter a name (up to 120 characters).' USING ERRCODE = '22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.agency_members m WHERE m.agency_id = p_agency_id AND m.user_id = p_user_id) THEN
    RAISE EXCEPTION 'That person isn''t on this agency''s team.' USING ERRCODE = '22023';
  END IF;
  UPDATE public.profiles SET full_name = v_name WHERE id = p_user_id;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.agency_set_member_name(uuid, uuid, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.agency_set_member_name(uuid, uuid, text) TO authenticated;
--> statement-breakpoint

-- 5. A confirmed sign-in email change (My profile → Sign-in & security, verified by Supabase) shows everywhere.
CREATE FUNCTION app.sync_profile_email() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.email IS DISTINCT FROM OLD.email AND NEW.email IS NOT NULL THEN
    UPDATE public.profiles SET email = NEW.email WHERE id = NEW.id AND email IS DISTINCT FROM NEW.email;
  END IF;
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.sync_profile_email() FROM public, authenticated;
--> statement-breakpoint
CREATE TRIGGER sync_profile_email AFTER UPDATE OF email ON auth.users
FOR EACH ROW EXECUTE FUNCTION app.sync_profile_email();
