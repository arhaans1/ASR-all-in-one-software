-- Agencies edit system roles for themselves (docs/HIERARCHY.md "Editing system roles"). An agency's version of a
-- system role is one agency_role_edits row (its keys in `permissions`); without one the built-in role_permissions
-- apply, so keys added to a system role by a later catalog update reach every agency that hasn't edited it.
-- "Reset to default" deletes the row.

-- 1. The table: read by the agency's people (like roles), written only through the functions below.
ALTER TABLE public.agency_role_edits ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.agency_role_edits FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT ON public.agency_role_edits TO authenticated;
--> statement-breakpoint
CREATE POLICY agency_role_edits_select ON public.agency_role_edits FOR SELECT TO authenticated
  USING (app.is_agency_member(agency_id) OR app.has_sub_account_in_agency(agency_id));
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.agency_role_edits FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.agency_role_edits FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER _access_memo_reset AFTER INSERT OR UPDATE OR DELETE ON public.agency_role_edits FOR EACH ROW EXECUTE FUNCTION app.reset_access_memo();
--> statement-breakpoint
CREATE TRIGGER _access_memo_reset_truncate AFTER TRUNCATE ON public.agency_role_edits FOR EACH STATEMENT EXECUTE FUNCTION app.reset_access_memo();
--> statement-breakpoint

-- 2. A role's keys in an agency: the agency's version of a system role when it has one, else the role's own.
CREATE FUNCTION app.role_keys(p_role_id uuid, p_agency_id uuid) RETURNS SETOF text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT rp.permission_key FROM public.role_permissions rp
  WHERE rp.role_id = p_role_id
    AND NOT EXISTS (SELECT 1 FROM public.agency_role_edits e WHERE e.agency_id = p_agency_id AND e.role_id = p_role_id)
  UNION
  SELECT k FROM public.agency_role_edits e CROSS JOIN LATERAL unnest(e.permissions) k
  WHERE e.agency_id = p_agency_id AND e.role_id = p_role_id;
$$;
--> statement-breakpoint
CREATE FUNCTION app.role_has(p_role_id uuid, p_agency_id uuid, p_key text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN e.role_id IS NOT NULL THEN p_key = ANY (e.permissions)
              ELSE EXISTS (SELECT 1 FROM public.role_permissions rp WHERE rp.role_id = p_role_id AND rp.permission_key = p_key) END
  FROM (SELECT 1) one LEFT JOIN public.agency_role_edits e ON e.agency_id = p_agency_id AND e.role_id = p_role_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.role_keys(uuid, uuid), app.role_has(uuid, uuid, text) FROM public, anon, authenticated;
--> statement-breakpoint

-- 3. Who can change a system role for an agency: the platform owner, or someone with the agency's "Invite and change
-- agency staff" (team.manage, the agency owner and admin by default) for a role not above their own rank.
CREATE FUNCTION app.system_role_editable(p_agency_id uuid, p_role_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.agencies a WHERE a.id = p_agency_id AND a.deleted_at IS NULL)
     AND EXISTS (SELECT 1 FROM public.roles r WHERE r.id = p_role_id AND r.is_system AND r.level IN ('agency', 'sub_account')
                 AND (app.is_platform_owner()
                      OR (coalesce(app.can_agency(p_agency_id, 'team.manage'), false) AND r.rank <= app.actor_rank(p_agency_id, NULL))));
$$;
--> statement-breakpoint
-- 4. Everything that reads a role's keys reads the agency's own version of a system role first.
CREATE OR REPLACE FUNCTION app.membership_grants(p_membership_id uuid, p_key text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN (
  SELECT (EXISTS (SELECT 1 FROM public.memberships m LEFT JOIN public.agency_role_edits e ON e.agency_id = m.agency_id AND e.role_id = m.role_id
                  WHERE m.id = p_membership_id
                    AND CASE WHEN e.role_id IS NOT NULL THEN p_key = ANY (e.permissions)
                             ELSE EXISTS (SELECT 1 FROM public.role_permissions rp WHERE rp.role_id = m.role_id AND rp.permission_key = p_key) END)
          OR EXISTS (SELECT 1 FROM public.membership_overrides o WHERE o.membership_id = p_membership_id AND o.permission_key = p_key AND o.effect = 'allow'))
     AND NOT EXISTS (SELECT 1 FROM public.membership_overrides o WHERE o.membership_id = p_membership_id AND o.permission_key = p_key AND o.effect = 'deny'));
END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.my_permissions(p_sub_account_id uuid)
 RETURNS SETOF text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET plan_cache_mode TO 'force_generic_plan'
AS $function$
BEGIN
  RETURN QUERY
    WITH sa AS (
      SELECT s.agency_id, s.plan_id, coalesce(s.billing_paused_at <= now(), false) AS paused
      FROM public.sub_accounts s JOIN public.agencies ag ON ag.id = s.agency_id AND ag.deleted_at IS NULL
        AND (ag.billing_paused_at IS NULL OR ag.billing_paused_at > now())
      WHERE s.id = p_sub_account_id AND s.status = 'active' AND s.deleted_at IS NULL),
    ms AS (
      SELECT m.id, m.role_id, m.agency_id FROM public.memberships m JOIN sa ON sa.agency_id = m.agency_id
      WHERE m.user_id = auth.uid() AND m.status = 'active'
        AND (m.sub_account_id IS NULL OR (m.sub_account_id = p_sub_account_id AND NOT sa.paused))),
    -- Keys at least one membership grants: (its role's keys, the agency's own version of a system role when it has one,
    -- + its allow overrides) - its deny overrides.
    granted AS (
      SELECT DISTINCT g.key FROM ms CROSS JOIN LATERAL (
        (SELECT rp.permission_key AS key FROM public.role_permissions rp WHERE rp.role_id = ms.role_id
           AND NOT EXISTS (SELECT 1 FROM public.agency_role_edits e WHERE e.agency_id = ms.agency_id AND e.role_id = ms.role_id)
         UNION
         SELECT unnest(e.permissions) FROM public.agency_role_edits e WHERE e.agency_id = ms.agency_id AND e.role_id = ms.role_id
         UNION
         SELECT o.permission_key FROM public.membership_overrides o WHERE o.membership_id = ms.id AND o.effect = 'allow')
        EXCEPT
        SELECT o.permission_key FROM public.membership_overrides o WHERE o.membership_id = ms.id AND o.effect = 'deny') g),
    -- Features not enabled in this client account (app.feature_state <> 'enabled').
    off_features AS (
      SELECT f.key, f.gates FROM public.features f CROSS JOIN sa
      CROSS JOIN LATERAL (SELECT coalesce(
          (SELECT o.state FROM public.agency_feature_overrides o WHERE o.agency_id = sa.agency_id AND o.feature_key = f.key),
          (SELECT pf.state FROM public.agencies a JOIN public.plans p ON p.key = a.plan AND p.level = 'agency' JOIN public.plan_features pf ON pf.plan_id = p.id
           WHERE a.id = sa.agency_id AND pf.feature_key = f.key),
          f.default_state,
          'hidden') AS state) ent
      CROSS JOIN LATERAL (SELECT coalesce(
          (SELECT x.state FROM public.sub_account_features x WHERE x.sub_account_id = p_sub_account_id AND x.feature_key = f.key),
          (SELECT pf.state FROM public.plan_features pf WHERE pf.plan_id = sa.plan_id AND pf.feature_key = f.key),
          'enabled') AS state) own
      WHERE (CASE WHEN app.state_rank(own.state) < app.state_rank(ent.state) THEN own.state ELSE ent.state END) <> 'enabled')
    SELECT p.key FROM public.permissions p CROSS JOIN sa
    WHERE p.level IN ('sub_account', 'agency')
      AND (NOT p.superadmin_only OR EXISTS (SELECT 1 FROM public.agency_superadmin_keys k WHERE k.agency_id = sa.agency_id AND k.permission_key = p.key))
      AND (p.level = 'agency' OR NOT EXISTS (SELECT 1 FROM off_features f WHERE f.gates = p.module OR f.gates = p.key))
      AND EXISTS (SELECT 1 FROM granted g WHERE g.key = p.key)
      AND (p.level = 'agency' OR p.key = p.module || '.view' OR EXISTS (SELECT 1 FROM granted g WHERE g.key = p.module || '.view'))
    ORDER BY p.key;
END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.actor_holds_role(p_role_id uuid, p_agency_id uuid, p_sub_account_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN NOT EXISTS (SELECT 1 FROM app.role_keys(p_role_id, p_agency_id) AS rp(permission_key)
    WHERE NOT coalesce(app.actor_holds(p_agency_id, p_sub_account_id, rp.permission_key), false));
END $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.ai_budget_recipients(p_sub_account_id uuid)
 RETURNS TABLE(email text, account_name text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT DISTINCT p.email, s.name FROM public.sub_accounts s
  JOIN public.memberships m ON m.agency_id = s.agency_id AND m.sub_account_id IS NULL AND m.status = 'active'
  JOIN LATERAL (SELECT WHERE app.role_has(m.role_id, m.agency_id, 'billing.manage')) rp ON true
  JOIN public.profiles p ON p.id = m.user_id
  WHERE s.id = p_sub_account_id AND p.email IS NOT NULL AND app.can_access_sub_account(p_sub_account_id);
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.ai_job_record_usage(p_job_id uuid, p_job_type text, p_provider text, p_model text, p_in integer, p_out integer, p_cache_read integer, p_cache_write integer, p_images integer, p_quality text, p_batch boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE j record; v_price public.ai_price_book; v_cost numeric; v_spend numeric; v_cap numeric; v_month text := to_char(now() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM'); v_warn boolean;
BEGIN
  SELECT * INTO j FROM public.ai_jobs WHERE id = p_job_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'job not found' USING ERRCODE = 'P0002'; END IF;
  v_price := app.ai_price(j.agency_id, p_provider, p_model);
  v_cost := CASE WHEN v_price.id IS NULL THEN 0 ELSE app.ai_cost(v_price, p_in, p_out, p_cache_read, p_cache_write, p_images, p_quality, coalesce(p_batch, false)) END;
  INSERT INTO public.ai_usage_events (agency_id, sub_account_id, job_id, project_id, user_id, job_type, provider, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
    image_count, quality, batch, cost_usd, price_id)
  VALUES (j.agency_id, j.sub_account_id, j.id, j.funnel_id, j.created_by, p_job_type, p_provider, p_model, coalesce(p_in, 0), coalesce(p_out, 0), coalesce(p_cache_read, 0), coalesce(p_cache_write, 0),
    coalesce(p_images, 0), p_quality, CASE WHEN p_batch THEN 1 ELSE 0 END, v_cost, v_price.id);
  UPDATE public.ai_jobs SET cost_usd = cost_usd + v_cost WHERE id = j.id;
  v_spend := app.ai_month_spend(j.sub_account_id);
  SELECT monthly_cap_usd INTO v_cap FROM public.ai_budgets WHERE sub_account_id = j.sub_account_id;
  IF v_cap IS NOT NULL AND v_spend >= v_cap * 0.8 THEN
    UPDATE public.ai_budgets SET warned_month = v_month WHERE sub_account_id = j.sub_account_id AND warned_month IS DISTINCT FROM v_month RETURNING true INTO v_warn;
  END IF;
  RETURN jsonb_build_object('cost', v_cost, 'spend', v_spend, 'cap', v_cap, 'warn_now', coalesce(v_warn, false), 'blocked', coalesce(v_cap IS NOT NULL AND v_spend >= v_cap, false),
    'recipients', CASE WHEN coalesce(v_warn, false) THEN (SELECT coalesce(jsonb_agg(DISTINCT p.email), '[]') FROM public.memberships m
        JOIN LATERAL (SELECT WHERE app.role_has(m.role_id, m.agency_id, 'billing.manage')) rp ON true JOIN public.profiles p ON p.id = m.user_id
        WHERE m.agency_id = j.agency_id AND m.sub_account_id IS NULL AND m.status = 'active' AND p.email IS NOT NULL) ELSE '[]'::jsonb END);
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
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.create_role(p_agency_id uuid, p_name text, p_clone_from uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE src record; v_id uuid;
BEGIN
  IF NOT (app.is_platform_owner() OR app.can_agency(p_agency_id, 'team.manage')) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  SELECT * INTO src FROM public.roles WHERE id = p_clone_from AND level <> 'platform' AND (agency_id IS NULL OR agency_id = p_agency_id);
  IF NOT FOUND THEN RAISE EXCEPTION 'pick a role to start from' USING ERRCODE = '22023'; END IF;
  IF length(trim(coalesce(p_name, ''))) = 0 OR length(p_name) > 60 THEN RAISE EXCEPTION 'name the role' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.roles (level, agency_id, name, is_system, cloned_from, rank)
  VALUES (src.level, p_agency_id, trim(p_name), false, src.id, least(src.rank, app.actor_rank(p_agency_id, NULL)))
  RETURNING id INTO v_id;
  INSERT INTO public.role_permissions (role_id, permission_key) SELECT v_id, rp.permission_key FROM app.role_keys(src.id, p_agency_id) AS rp(permission_key) JOIN public.permissions p ON p.key = rp.permission_key;
  RETURN v_id;
END; $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.create_sub_account_role(p_sub_account_id uuid, p_name text, p_clone_from uuid, p_data_scope text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE s record; src record; v_id uuid;
BEGIN
  SELECT * INTO s FROM public.sub_accounts WHERE id = p_sub_account_id AND deleted_at IS NULL;
  IF NOT FOUND OR NOT (app.is_platform_owner() OR app.can_agency(s.agency_id, 'team.manage') OR app.can(s.id, 'users.manage_users')) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO src FROM public.roles WHERE id = p_clone_from AND level = 'sub_account'
    AND (is_system OR (agency_id = s.agency_id AND (sub_account_id IS NULL OR sub_account_id = s.id)));
  IF NOT FOUND THEN RAISE EXCEPTION 'pick a role to start from' USING ERRCODE = '22023'; END IF;
  IF length(trim(coalesce(p_name, ''))) = 0 OR length(p_name) > 60 THEN RAISE EXCEPTION 'name the role' USING ERRCODE = '22023'; END IF;
  IF p_data_scope IS NOT NULL AND p_data_scope NOT IN ('all', 'team', 'assigned') THEN RAISE EXCEPTION 'invalid' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.roles (level, agency_id, sub_account_id, name, is_system, cloned_from, rank, data_scope)
  VALUES ('sub_account', s.agency_id, s.id, trim(p_name), false, src.id, least(src.rank, app.actor_rank(s.agency_id, s.id)), coalesce(p_data_scope, src.data_scope))
  RETURNING id INTO v_id;
  INSERT INTO public.role_permissions (role_id, permission_key)
  SELECT v_id, rp.permission_key FROM app.role_keys(src.id, s.agency_id) AS rp(permission_key) JOIN public.permissions p ON p.key = rp.permission_key
  WHERE p.level = 'sub_account'
    AND (NOT p.superadmin_only OR EXISTS (SELECT 1 FROM public.agency_superadmin_keys k WHERE k.agency_id = s.agency_id AND k.permission_key = p.key))
    AND coalesce(app.actor_holds(s.agency_id, s.id, rp.permission_key), false);
  RETURN v_id;
END; $function$;
--> statement-breakpoint
-- 5. Keys the Agency owner role always keeps, so someone can always manage roles and the team.
CREATE FUNCTION app.owner_role_locked_keys() RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$ SELECT ARRAY['sub_accounts.view', 'team.manage']::text[] $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.owner_role_locked_keys() FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.owner_role_locked_keys() TO authenticated;
--> statement-breakpoint

-- 6. Save an agency's version of a system role: the whole set of keys. Keys being added go through the same checks
-- as custom roles (app.set_role_permission): they fit the role's level, super-admin-only keys only once switched on
-- for the agency, and only keys the editor holds. A set equal to the built-in one goes back to the default.
-- `base_permissions` remembers the built-in keys the agency has seen; built-in keys added later and not in the edited
-- version show as new until added, or until p_dismiss_new marks them seen. Returns how many in the agency hold it.
CREATE FUNCTION app.save_system_role(p_agency_id uuid, p_role_id uuid, p_keys text[], p_dismiss_new boolean DEFAULT false) RETURNS integer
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
    RAISE EXCEPTION 'the Agency owner role always keeps "See client accounts" and "Invite and change agency staff", so someone can manage roles and the team' USING ERRCODE = '22023';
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
-- "Reset to default": the agency goes back to the built-in keys (and gets later updates to them again).
CREATE FUNCTION app.reset_system_role(p_agency_id uuid, p_role_id uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_n integer;
BEGIN
  IF NOT app.system_role_editable(p_agency_id, p_role_id) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  DELETE FROM public.agency_role_edits WHERE agency_id = p_agency_id AND role_id = p_role_id;
  SELECT count(*)::int INTO v_n FROM public.memberships WHERE agency_id = p_agency_id AND role_id = p_role_id;
  RETURN v_n;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.system_role_editable(uuid, uuid), app.save_system_role(uuid, uuid, text[], boolean), app.reset_system_role(uuid, uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.system_role_editable(uuid, uuid), app.save_system_role(uuid, uuid, text[], boolean), app.reset_system_role(uuid, uuid) TO authenticated;
--> statement-breakpoint

-- 7. Team members' course and community access follows their role (app.on_role_permission_team_sync does it for
-- custom roles): when an agency's version changes courses.view or community.view, sync everyone holding it there.
CREATE FUNCTION app.on_agency_role_edit_team_sync() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_agency uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.agency_id ELSE NEW.agency_id END;
  v_role uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.role_id ELSE NEW.role_id END;
  v_watch text[] := ARRAY['courses.view', 'community.view'];
  v_def text[]; v_old text[]; v_new text[]; m record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.agencies a WHERE a.id = v_agency) THEN RETURN NULL; END IF;
  SELECT coalesce(array_agg(rp.permission_key ORDER BY rp.permission_key), '{}') INTO v_def FROM public.role_permissions rp WHERE rp.role_id = v_role AND rp.permission_key = ANY (v_watch);
  v_old := CASE WHEN TG_OP = 'INSERT' THEN v_def ELSE ARRAY(SELECT x FROM unnest(OLD.permissions) x WHERE x = ANY (v_watch) ORDER BY x) END;
  v_new := CASE WHEN TG_OP = 'DELETE' THEN v_def ELSE ARRAY(SELECT x FROM unnest(NEW.permissions) x WHERE x = ANY (v_watch) ORDER BY x) END;
  IF v_old = v_new THEN RETURN NULL; END IF;
  FOR m IN SELECT id, user_id, agency_id, sub_account_id FROM public.memberships WHERE agency_id = v_agency AND role_id = v_role LOOP
    PERFORM app.team_sync_membership(m.id, m.user_id, m.agency_id, m.sub_account_id);
  END LOOP;
  RETURN NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.on_agency_role_edit_team_sync() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER team_portal_sync AFTER INSERT OR UPDATE OR DELETE ON public.agency_role_edits
FOR EACH ROW EXECUTE FUNCTION app.on_agency_role_edit_team_sync();
