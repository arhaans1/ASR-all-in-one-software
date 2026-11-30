-- Platform super admins and invitations.
--
-- * A platform admin counts as a member (and owner) of every agency, so every existing policy
--   that goes through app.is_agency_member / app.is_agency_owner lets them in.
-- * Invitations are created by agency owners (agency team) or by anyone who manages a client
--   sub-account (its team). They are accepted only through app.accept_invitation(), which checks
--   that the signed-in user's email matches the invitation.

CREATE FUNCTION app.is_platform_admin() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.platform_admins a WHERE a.user_id = auth.uid());
$$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.is_agency_member(p_agency_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.is_platform_admin() OR EXISTS (
    SELECT 1 FROM public.agency_members m
    WHERE m.agency_id = p_agency_id AND m.user_id = auth.uid()
  );
$$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.is_agency_owner(p_agency_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.is_platform_admin() OR EXISTS (
    SELECT 1 FROM public.agency_members m
    WHERE m.agency_id = p_agency_id AND m.user_id = auth.uid() AND m.role = 'owner'
  );
$$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.can_access_sub_account(p_sub_account_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.sub_accounts s
    WHERE s.id = p_sub_account_id AND app.is_agency_member(s.agency_id)
  ) OR app.is_sub_account_member(p_sub_account_id);
$$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.can_manage_sub_account(p_sub_account_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.sub_accounts s
    WHERE s.id = p_sub_account_id AND app.is_agency_member(s.agency_id)
  ) OR app.is_sub_account_admin(p_sub_account_id);
$$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.can_see_profile(p_user_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p_user_id = auth.uid()
  OR app.is_platform_admin()
  OR EXISTS (
    SELECT 1 FROM public.agency_members me
    WHERE me.user_id = auth.uid() AND (
      EXISTS (SELECT 1 FROM public.agency_members t WHERE t.agency_id = me.agency_id AND t.user_id = p_user_id)
      OR EXISTS (SELECT 1 FROM public.sub_account_members t WHERE t.agency_id = me.agency_id AND t.user_id = p_user_id)
    )
  )
  OR EXISTS (
    SELECT 1 FROM public.sub_account_members me
    WHERE me.user_id = auth.uid() AND (
      EXISTS (SELECT 1 FROM public.sub_account_members t WHERE t.sub_account_id = me.sub_account_id AND t.user_id = p_user_id)
      OR EXISTS (SELECT 1 FROM public.agency_members t WHERE t.agency_id = me.agency_id AND t.user_id = p_user_id)
    )
  );
$$;
--> statement-breakpoint

-- Platform admins create agencies without becoming a member; the owner joins by invitation.
CREATE FUNCTION app.admin_create_agency(p_name text, p_slug text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_agency uuid;
BEGIN
  IF NOT app.is_platform_admin() THEN
    RAISE EXCEPTION 'only platform admins can do this' USING ERRCODE = '42501';
  END IF;
  IF p_slug !~ '^[a-z0-9](?:[a-z0-9-]{1,46}[a-z0-9])$' THEN
    RAISE EXCEPTION 'invalid agency slug' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.agencies (name, slug) VALUES (trim(p_name), p_slug) RETURNING id INTO v_agency;
  RETURN v_agency;
END;
$$;
--> statement-breakpoint

-- What an invitation link points to, for showing on the accept page. Returns no rows if unknown.
CREATE FUNCTION app.get_invitation(p_token text)
RETURNS TABLE (
  id uuid, agency_id uuid, agency_name text, sub_account_id uuid, sub_account_name text,
  email text, agency_role public.agency_role, sub_account_role public.sub_account_role,
  modules text[], invited_by_name text, status text
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT i.id, i.agency_id, a.name, i.sub_account_id, s.name, i.email, i.agency_role, i.sub_account_role,
         i.modules, COALESCE(p.full_name, p.email),
         CASE WHEN i.accepted_at IS NOT NULL THEN 'accepted'
              WHEN i.revoked_at IS NOT NULL THEN 'revoked'
              WHEN i.expires_at < now() THEN 'expired'
              ELSE 'pending' END
  FROM public.invitations i
  JOIN public.agencies a ON a.id = i.agency_id
  LEFT JOIN public.sub_accounts s ON s.id = i.sub_account_id
  LEFT JOIN public.profiles p ON p.id = i.invited_by
  WHERE auth.uid() IS NOT NULL
    AND i.token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex');
$$;
--> statement-breakpoint

CREATE FUNCTION app.accept_invitation(p_token text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_user uuid := auth.uid();
  v_email text;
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
  ELSE
    INSERT INTO public.sub_account_members (sub_account_id, agency_id, user_id, role, modules)
    VALUES (inv.sub_account_id, inv.agency_id, v_user, inv.sub_account_role, inv.modules)
    ON CONFLICT (sub_account_id, user_id) DO UPDATE SET role = EXCLUDED.role, modules = EXCLUDED.modules;
  END IF;

  UPDATE public.invitations SET accepted_at = now(), accepted_by = v_user WHERE id = inv.id;
  RETURN jsonb_build_object('agency_id', inv.agency_id, 'sub_account_id', inv.sub_account_id);
END;
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.is_platform_admin(), app.admin_create_agency(text, text),
  app.get_invitation(text), app.accept_invitation(text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.is_platform_admin(), app.admin_create_agency(text, text),
  app.get_invitation(text), app.accept_invitation(text) TO authenticated;
--> statement-breakpoint

-- ── Triggers ─────────────────────────────────────────────────────────────────────────
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.invitations
FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.invitations
FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR DELETE ON public.platform_admins
FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint

-- ── RLS ──────────────────────────────────────────────────────────────────────────────
ALTER TABLE public.platform_admins ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.invitations ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.platform_admins FROM anon, authenticated;
--> statement-breakpoint
CREATE POLICY platform_admins_select ON public.platform_admins FOR SELECT TO authenticated
  USING (app.is_platform_admin());
--> statement-breakpoint

-- Agency-team invitations: visible to the agency team, managed by owners.
-- Client-team invitations: visible to and managed by whoever manages that sub-account.
CREATE POLICY invitations_select ON public.invitations FOR SELECT TO authenticated
  USING (
    (sub_account_id IS NULL AND app.is_agency_member(agency_id))
    OR (sub_account_id IS NOT NULL AND app.can_manage_sub_account(sub_account_id))
  );
--> statement-breakpoint
CREATE POLICY invitations_insert ON public.invitations FOR INSERT TO authenticated
  WITH CHECK (
    invited_by = (SELECT auth.uid()) AND (
      (sub_account_id IS NULL AND app.is_agency_owner(agency_id))
      OR (sub_account_id IS NOT NULL AND app.can_manage_sub_account(sub_account_id))
    )
  );
--> statement-breakpoint
CREATE POLICY invitations_update ON public.invitations FOR UPDATE TO authenticated
  USING (
    (sub_account_id IS NULL AND app.is_agency_owner(agency_id))
    OR (sub_account_id IS NOT NULL AND app.can_manage_sub_account(sub_account_id))
  )
  WITH CHECK (
    (sub_account_id IS NULL AND app.is_agency_owner(agency_id))
    OR (sub_account_id IS NOT NULL AND app.can_manage_sub_account(sub_account_id))
  );
--> statement-breakpoint
CREATE POLICY invitations_delete ON public.invitations FOR DELETE TO authenticated
  USING (
    (sub_account_id IS NULL AND app.is_agency_owner(agency_id))
    OR (sub_account_id IS NOT NULL AND app.can_manage_sub_account(sub_account_id))
  );
