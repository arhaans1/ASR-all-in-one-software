-- "Edit client accounts" (sub_accounts.edit), an agency permission (docs/HIERARCHY.md "Editing client accounts"): change
-- an existing client account's name, time zone, kind, who manages it and the client's app access (onboarding lock). It
-- replaces the old mix of the account's own settings.edit (which a custom agency role could hold without the Settings
-- module, so app.can refused it) and sub_accounts.create. Agency owners always can. Additive: every role that can create
-- client accounts today gets it, built-in or custom.

-- 1. The key (permissions-catalog.ts).
INSERT INTO public.permissions (key, module, level, label, is_sensitive, superadmin_only) VALUES
  ('sub_accounts.edit', 'sub_accounts', 'agency', 'Edit client accounts', false, false)
ON CONFLICT (key) DO UPDATE SET module = excluded.module, level = excluded.level, label = excluded.label, is_sensitive = excluded.is_sensitive, superadmin_only = excluded.superadmin_only;
--> statement-breakpoint

-- 2. Every role (built-in or an agency's custom role) that can create client accounts can edit them.
INSERT INTO public.role_permissions (role_id, permission_key)
SELECT rp.role_id, 'sub_accounts.edit' FROM public.role_permissions rp WHERE rp.permission_key = 'sub_accounts.create'
ON CONFLICT DO NOTHING;
--> statement-breakpoint

-- 3. Agencies' own versions of built-in roles: the same where they kept "Create client accounts" (and known, not "New").
UPDATE public.agency_role_edits e
SET permissions = (SELECT array_agg(DISTINCT x ORDER BY x) FROM unnest(e.permissions || ARRAY['sub_accounts.edit']) x),
    base_permissions = (SELECT array_agg(DISTINCT x ORDER BY x) FROM unnest(e.base_permissions || ARRAY['sub_accounts.edit']) x)
WHERE 'sub_accounts.create' = ANY (e.permissions);
--> statement-breakpoint

-- 4. Who can edit an existing client account: the agency's owners (billing.manage, which only they hold), anyone whose
-- agency role has "Edit client accounts", and the platform owner on an owner visit (can_agency_on).
CREATE FUNCTION app.can_edit_client_account(p_agency_id uuid, p_sub_account_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.can_agency(p_agency_id, 'billing.manage') OR app.can_agency_on(p_agency_id, p_sub_account_id, 'sub_accounts.edit');
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.can_edit_client_account(uuid, uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.can_edit_client_account(uuid, uuid) TO authenticated;
--> statement-breakpoint

-- 5. Name and time zone: "Edit client accounts" at the agency, or the account's own settings.edit (its own admins, on
-- Settings → Account). Kind: "Edit client accounts".
CREATE OR REPLACE FUNCTION app.update_sub_account(p_sub_account_id uuid, p_name text, p_timezone text, p_kind text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE s public.sub_accounts%ROWTYPE; v_name text := btrim(coalesce(p_name, '')); v_kind text;
BEGIN
  SELECT * INTO s FROM public.sub_accounts WHERE id = p_sub_account_id FOR UPDATE;
  IF NOT FOUND OR s.deleted_at IS NOT NULL OR NOT app.agency_live(s.agency_id) THEN RAISE EXCEPTION 'client account not found' USING ERRCODE = 'P0002'; END IF;
  IF NOT (app.can_edit_client_account(s.agency_id, s.id) OR app.can(s.id, 'settings.edit') OR app.platform_sub_access(s.id)) THEN
    RAISE EXCEPTION 'you don''t have permission to change this account''s settings (ask your agency owner for "Edit client accounts")' USING ERRCODE = '42501';
  END IF;
  IF length(v_name) < 2 OR length(v_name) > 100 THEN RAISE EXCEPTION 'the name must be 2 to 100 characters' USING ERRCODE = '22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name = p_timezone) THEN
    RAISE EXCEPTION 'unknown time zone (use a name like Asia/Kolkata)' USING ERRCODE = '22023';
  END IF;
  v_kind := coalesce(nullif(p_kind, ''), s.kind);
  IF v_kind <> s.kind THEN
    IF v_kind NOT IN ('client', 'internal') THEN RAISE EXCEPTION 'unknown kind' USING ERRCODE = '22023'; END IF;
    IF NOT app.can_edit_client_account(s.agency_id, s.id) THEN
      RAISE EXCEPTION 'only agency staff who can edit client accounts can change whether it''s a client or your own workspace' USING ERRCODE = '42501';
    END IF;
    IF v_kind = 'client' AND app.workspace_sells_plans(s.id) > 0 THEN
      RAISE EXCEPTION 'this workspace sells client plans, so it has to stay your own workspace' USING ERRCODE = '22023';
    END IF;
    IF v_kind = 'internal' AND s.billing_subscription_id IS NOT NULL THEN
      RAISE EXCEPTION 'this account is paid for by a client plan subscription, so it has to stay a client account' USING ERRCODE = '22023';
    END IF;
  END IF;
  UPDATE public.sub_accounts SET name = v_name, timezone = p_timezone, kind = v_kind,
    billing_paused_at = CASE WHEN v_kind = 'internal' THEN NULL ELSE billing_paused_at END,
    billing_pause_reason = CASE WHEN v_kind = 'internal' THEN NULL ELSE billing_pause_reason END
  WHERE id = s.id;
END; $$;
--> statement-breakpoint

-- 6. Who manages it (managed / self): "Edit client accounts".
CREATE OR REPLACE FUNCTION app.set_sub_account_management(p_sub_account_id uuid, p_management text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE s public.sub_accounts%ROWTYPE;
BEGIN
  SELECT * INTO s FROM public.sub_accounts WHERE id = p_sub_account_id FOR UPDATE;
  IF NOT FOUND OR s.deleted_at IS NOT NULL OR NOT app.agency_live(s.agency_id) THEN
    RAISE EXCEPTION 'client account not found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT app.can_edit_client_account(s.agency_id, s.id) THEN
    RAISE EXCEPTION 'only agency staff who can edit client accounts can change who manages an account' USING ERRCODE = '42501';
  END IF;
  IF p_management IS NULL OR p_management NOT IN ('managed', 'self') THEN
    RAISE EXCEPTION 'management must be managed or self' USING ERRCODE = '22023';
  END IF;
  IF p_management = s.management THEN RETURN; END IF;
  UPDATE public.sub_accounts SET management = p_management WHERE id = s.id;
  IF p_management = 'self' THEN
    PERFORM set_config('app.library_system', 'on', true);
    UPDATE public.media_folders SET system_key = NULL, hidden = false
    WHERE sub_account_id = s.id AND (system_key IS NOT NULL OR hidden);
    PERFORM set_config('app.library_system', '', true);
  ELSE
    PERFORM app.library_apply_template(s.id);
  END IF;
END; $$;
--> statement-breakpoint

-- 7. The client's app access (onboarding lock): "Edit client accounts", or "Create client accounts" as before (the new
-- account dialog locks a new account right after creating it); opening it also by the agency's team with projects.edit
-- in the account, as before.
CREATE OR REPLACE FUNCTION app.set_onboarding_lock(p_sub_account_id uuid, p_lock text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE s public.sub_accounts%ROWTYPE;
BEGIN
  SELECT * INTO s FROM public.sub_accounts WHERE id = p_sub_account_id FOR UPDATE;
  IF NOT FOUND OR s.deleted_at IS NOT NULL OR NOT app.agency_live(s.agency_id) THEN
    RAISE EXCEPTION 'client account not found' USING ERRCODE = 'P0002';
  END IF;
  IF p_lock IS NULL OR p_lock NOT IN ('open', 'locked') THEN
    RAISE EXCEPTION 'the lock must be open or locked' USING ERRCODE = '22023';
  END IF;
  IF NOT (app.can_edit_client_account(s.agency_id, s.id) OR app.can_agency_on(s.agency_id, s.id, 'sub_accounts.create')
          OR (p_lock = 'open' AND (app.is_agency_member(s.agency_id) OR app.platform_sub_access(s.id)) AND app.can(s.id, 'projects.edit'))) THEN
    RAISE EXCEPTION 'only your agency''s team can lock or unlock onboarding' USING ERRCODE = '42501';
  END IF;
  IF p_lock = 'locked' AND (s.kind <> 'client' OR s.management <> 'managed') THEN
    RAISE EXCEPTION 'only client accounts your agency manages can be locked until onboarding is complete' USING ERRCODE = '22023';
  END IF;
  IF p_lock = s.onboarding_lock THEN RETURN; END IF;
  UPDATE public.sub_accounts SET onboarding_lock = p_lock WHERE id = s.id;
END; $$;
