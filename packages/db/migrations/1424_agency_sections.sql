-- Agency sections (docs/HIERARCHY.md "Agency sections"): one key per part of the agency menu, so an agency can give
-- someone only the sections it chooses (e.g. My board, Projects, Team chat and Meta Ads, plus every client account).
-- Pages, server actions and MCP tools check them (apps/web/src/lib/agency-sections.ts). Additive: nobody who has a
-- section today loses it except the built-in Agency manager and Agency staff, which keep My board, Projects and Team chat.

-- 1. The keys (permissions-catalog.ts AGENCY_SECTION_KEYS).
INSERT INTO public.permissions (key, module, level, label, is_sensitive, superadmin_only) VALUES
  ('agency_sections.clients', 'agency_sections', 'agency', 'Client accounts list', false, false),
  ('agency_sections.board', 'agency_sections', 'agency', 'My board', false, false),
  ('agency_sections.projects', 'agency_sections', 'agency', 'Projects', false, false),
  ('agency_sections.chat', 'agency_sections', 'agency', 'Team chat', false, false),
  ('agency_sections.plans', 'agency_sections', 'agency', 'Plans & features', false, false),
  ('agency_sections.templates', 'agency_sections', 'agency', 'Templates', false, false),
  ('agency_sections.prospecting', 'agency_sections', 'agency', 'Prospecting', false, false),
  ('agency_sections.meta_ads', 'agency_sections', 'agency', 'Meta Ads', false, false),
  ('agency_sections.reports', 'agency_sections', 'agency', 'Reports', false, false),
  ('agency_sections.revenue', 'agency_sections', 'agency', 'SaaS income', false, false),
  ('agency_sections.activity', 'agency_sections', 'agency', 'Activity', false, false),
  ('agency_sections.team', 'agency_sections', 'agency', 'Team', false, false),
  ('agency_sections.roles', 'agency_sections', 'agency', 'Roles', false, false),
  ('agency_sections.client_tickets', 'agency_sections', 'agency', 'Client tickets', false, false),
  ('agency_sections.support_access', 'agency_sections', 'agency', 'Support access', false, false),
  ('agency_sections.help', 'agency_sections', 'agency', 'Help', false, false),
  ('agency_sections.ai_spend', 'agency_sections', 'agency', 'AI spend', false, false),
  ('agency_sections.usage', 'agency_sections', 'agency', 'Plan & usage', false, false)
ON CONFLICT (key) DO UPDATE SET module = excluded.module, level = excluded.level, label = excluded.label, is_sensitive = excluded.is_sensitive, superadmin_only = excluded.superadmin_only;
--> statement-breakpoint

-- 2. Built-in roles: Agency owner and admin get every section; Agency manager and staff My board, Projects, Team chat.
INSERT INTO public.role_permissions (role_id, permission_key)
SELECT r.id, k FROM public.roles r CROSS JOIN unnest(ARRAY['agency_sections.clients', 'agency_sections.board', 'agency_sections.projects', 'agency_sections.chat', 'agency_sections.plans', 'agency_sections.templates', 'agency_sections.prospecting', 'agency_sections.meta_ads', 'agency_sections.reports', 'agency_sections.revenue', 'agency_sections.activity', 'agency_sections.team', 'agency_sections.roles', 'agency_sections.client_tickets', 'agency_sections.support_access', 'agency_sections.help', 'agency_sections.ai_spend', 'agency_sections.usage']::text[]) k
WHERE r.is_system AND r.key IN ('agency_owner', 'agency_admin')
UNION ALL
SELECT r.id, k FROM public.roles r CROSS JOIN unnest(ARRAY['agency_sections.board', 'agency_sections.projects', 'agency_sections.chat']::text[]) k
WHERE r.is_system AND r.key IN ('agency_manager', 'agency_staff')
ON CONFLICT DO NOTHING;
--> statement-breakpoint

-- 3. Agencies' own versions of those roles get the same keys (and see them as known, not "New").
UPDATE public.agency_role_edits e
SET permissions = (SELECT array_agg(DISTINCT x ORDER BY x) FROM unnest(e.permissions || v.keys) x),
    base_permissions = (SELECT array_agg(DISTINCT x ORDER BY x) FROM unnest(e.base_permissions || v.keys) x)
FROM public.roles r
CROSS JOIN LATERAL (SELECT CASE WHEN r.key IN ('agency_owner', 'agency_admin') THEN ARRAY['agency_sections.clients', 'agency_sections.board', 'agency_sections.projects', 'agency_sections.chat', 'agency_sections.plans', 'agency_sections.templates', 'agency_sections.prospecting', 'agency_sections.meta_ads', 'agency_sections.reports', 'agency_sections.revenue', 'agency_sections.activity', 'agency_sections.team', 'agency_sections.roles', 'agency_sections.client_tickets', 'agency_sections.support_access', 'agency_sections.help', 'agency_sections.ai_spend', 'agency_sections.usage']::text[] ELSE ARRAY['agency_sections.board', 'agency_sections.projects', 'agency_sections.chat']::text[] END AS keys) v
WHERE r.id = e.role_id AND r.is_system AND r.key IN ('agency_owner', 'agency_admin', 'agency_manager', 'agency_staff');
--> statement-breakpoint

-- 4. Agencies' custom agency roles keep seeing every section, as they do today; agencies narrow them on Roles.
INSERT INTO public.role_permissions (role_id, permission_key)
SELECT r.id, k FROM public.roles r CROSS JOIN unnest(ARRAY['agency_sections.clients', 'agency_sections.board', 'agency_sections.projects', 'agency_sections.chat', 'agency_sections.plans', 'agency_sections.templates', 'agency_sections.prospecting', 'agency_sections.meta_ads', 'agency_sections.reports', 'agency_sections.revenue', 'agency_sections.activity', 'agency_sections.team', 'agency_sections.roles', 'agency_sections.client_tickets', 'agency_sections.support_access', 'agency_sections.help', 'agency_sections.ai_spend', 'agency_sections.usage']::text[]) k
WHERE NOT r.is_system AND r.level = 'agency'
ON CONFLICT DO NOTHING;
--> statement-breakpoint

-- 5. The Agency owner role always keeps the Client accounts list, Team and Roles sections too, so someone can always
-- open the pages that manage roles and the team.
CREATE OR REPLACE FUNCTION app.owner_role_locked_keys() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$ SELECT ARRAY['sub_accounts.view', 'team.manage', 'agency_sections.clients', 'agency_sections.team', 'agency_sections.roles']::text[] $$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.save_system_role(p_agency_id uuid, p_role_id uuid, p_keys text[], p_dismiss_new boolean DEFAULT false) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record; e record; p record; k text; v_keys text[]; v_defaults text[]; v_current text[]; v_n integer;
BEGIN
  SELECT * INTO r FROM public.roles WHERE id = p_role_id AND is_system AND level IN ('agency', 'sub_account');
  IF NOT FOUND OR NOT app.system_role_editable(p_agency_id, p_role_id) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF coalesce(array_length(p_keys, 1), 0) > 500 THEN RAISE EXCEPTION 'invalid' USING ERRCODE = '22023'; END IF;
  SELECT coalesce(array_agg(DISTINCT x ORDER BY x), '{}') INTO v_keys FROM unnest(coalesce(p_keys, '{}')) x WHERE x IS NOT NULL;
  SELECT coalesce(array_agg(rp.permission_key ORDER BY rp.permission_key), '{}') INTO v_defaults FROM public.role_permissions rp WHERE rp.role_id = p_role_id;
  SELECT coalesce(array_agg(x), '{}') INTO v_current FROM app.role_keys(p_role_id, p_agency_id) x;
  FOREACH k IN ARRAY v_keys LOOP
    SELECT * INTO p FROM public.permissions WHERE key = k;
    IF NOT FOUND OR p.level = 'platform' OR (r.level = 'sub_account' AND p.level <> 'sub_account') THEN
      RAISE EXCEPTION 'that permission doesn''t fit this role' USING ERRCODE = '22023';
    END IF;
    IF k <> ALL (v_current) THEN
      IF p.superadmin_only AND NOT EXISTS (SELECT 1 FROM public.agency_superadmin_keys s WHERE s.agency_id = p_agency_id AND s.permission_key = k) THEN
        RAISE EXCEPTION 'only the platform owner can switch this on for your agency' USING ERRCODE = '42501';
      END IF;
      IF NOT coalesce(app.actor_holds(p_agency_id, NULL, k), false) THEN RAISE EXCEPTION 'you can''t give a permission you don''t have' USING ERRCODE = '42501'; END IF;
    END IF;
  END LOOP;
  IF r.key = 'agency_owner' AND NOT v_keys @> app.owner_role_locked_keys() THEN
    RAISE EXCEPTION 'the Agency owner role always keeps "See client accounts", "Invite and change agency staff" and the Client accounts list, Team and Roles sections, so someone can manage roles and the team' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO e FROM public.agency_role_edits WHERE agency_id = p_agency_id AND role_id = p_role_id;
  IF v_keys = v_defaults THEN
    DELETE FROM public.agency_role_edits WHERE agency_id = p_agency_id AND role_id = p_role_id;
  ELSIF e.role_id IS NULL THEN
    INSERT INTO public.agency_role_edits (agency_id, role_id, permissions, base_permissions, updated_by)
    VALUES (p_agency_id, p_role_id, v_keys, v_defaults, auth.uid());
  ELSE
    UPDATE public.agency_role_edits SET permissions = v_keys, updated_by = auth.uid(),
      base_permissions = CASE WHEN p_dismiss_new THEN v_defaults
        ELSE (SELECT coalesce(array_agg(DISTINCT x ORDER BY x), '{}') FROM unnest(e.base_permissions || (SELECT coalesce(array_agg(y), '{}') FROM unnest(v_keys) y WHERE y = ANY (v_defaults))) x) END
    WHERE agency_id = p_agency_id AND role_id = p_role_id;
  END IF;
  SELECT count(*)::int INTO v_n FROM public.memberships WHERE agency_id = p_agency_id AND role_id = p_role_id;
  RETURN v_n;
END $$;
--> statement-breakpoint

-- 6. Agency invitations can carry an agency role (Agency manager, Agency staff or a custom agency role; owners are
-- invited as owners): same rules as giving it on the Team page (not above the inviter, only keys they hold).
CREATE OR REPLACE FUNCTION app.check_invitation_role()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE r record;
BEGIN
  IF NEW.role_id IS NULL OR (TG_OP = 'UPDATE' AND NEW.role_id IS NOT DISTINCT FROM OLD.role_id) THEN RETURN NEW; END IF;
  SELECT * INTO r FROM public.roles WHERE id = NEW.role_id;
  IF NOT FOUND OR NOT app.role_fits(NEW.role_id, NEW.agency_id, NEW.sub_account_id)
     OR (NEW.sub_account_id IS NOT NULL AND r.level <> 'sub_account')
     OR (NEW.sub_account_id IS NULL AND (r.level <> 'agency' OR r.key IS NOT DISTINCT FROM 'agency_owner' OR NEW.agency_role IS DISTINCT FROM 'staff')) THEN
    RAISE EXCEPTION 'that role can''t be used here' USING ERRCODE = '22023';
  END IF;
  IF r.rank > app.actor_rank(NEW.agency_id, NEW.sub_account_id) THEN RAISE EXCEPTION 'you can''t give a role above your own' USING ERRCODE = '42501'; END IF;
  IF NOT r.is_system AND NOT app.actor_holds_role(NEW.role_id, NEW.agency_id, NEW.sub_account_id) THEN
    RAISE EXCEPTION 'that role has permissions you don''t have' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END; $function$;
--> statement-breakpoint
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

  UPDATE public.invitations SET accepted_at = now(), accepted_by = v_user WHERE id = inv.id;
  RETURN jsonb_build_object('agency_id', inv.agency_id, 'sub_account_id', inv.sub_account_id);
END;
$function$;
