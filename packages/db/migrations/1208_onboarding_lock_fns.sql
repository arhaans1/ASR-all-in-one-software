-- Onboarding lock (docs/ONBOARDING-REVAMP.md "Onboarding lock"): a managed client account can keep its client's own
-- logins on the Onboarding tab until onboarding is complete. Every existing account stays open (the column's default).
--
--   * app.can (so app.has_module, every RLS policy and app function that asks it, and the app's own checks) refuses
--     every permission but Client onboarding's to the client's own people while the account is locked. The agency's
--     team (an agency-wide membership) and platform support visits are never locked. app.my_permissions is unchanged:
--     it still lists what the person will have, so the menu can show those items with a lock.
--   * app.set_onboarding_lock: the agency's team locks or opens it by hand.
--   * app.complete_onboarding: once the intake is submitted and every onboarding task of the current project is done,
--     the account opens, the completion time is kept and the team gets an "onboarding_complete" alert.

-- 0871's app.can_uncached, plus the lock (sa.locked, ms.wide). Keeps 1008's generic plan.
CREATE OR REPLACE FUNCTION app.can_uncached(p_sub_account_id uuid, p_key text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET plan_cache_mode = force_generic_plan
AS $function$
BEGIN
  RETURN (
  WITH perm AS (SELECT p.key, p.module, p.level, p.superadmin_only FROM public.permissions p WHERE p.key = p_key AND p.level IN ('sub_account', 'agency')),
  sa AS (SELECT s.agency_id, coalesce(s.billing_paused_at <= now(), false) AS paused,
           (s.onboarding_lock = 'locked' AND s.kind = 'client' AND s.management = 'managed') AS locked
         FROM public.sub_accounts s JOIN public.agencies ag ON ag.id = s.agency_id AND ag.deleted_at IS NULL
           AND (ag.billing_paused_at IS NULL OR ag.billing_paused_at > now())
         WHERE s.id = p_sub_account_id AND s.status = 'active' AND s.deleted_at IS NULL),
  ms AS (SELECT m.id, m.sub_account_id IS NULL AS wide FROM public.memberships m JOIN sa ON sa.agency_id = m.agency_id
         WHERE m.user_id = auth.uid() AND m.status = 'active'
           AND (m.sub_account_id IS NULL OR (m.sub_account_id = p_sub_account_id AND NOT sa.paused)))
  SELECT EXISTS (
    SELECT 1 FROM perm, sa
    WHERE (NOT perm.superadmin_only OR EXISTS (SELECT 1 FROM public.agency_superadmin_keys k WHERE k.agency_id = sa.agency_id AND k.permission_key = perm.key))
      AND (perm.level = 'agency' OR app.key_features_enabled(p_sub_account_id, perm.key, perm.module))
      AND EXISTS (SELECT 1 FROM ms WHERE app.membership_grants(ms.id, perm.key))
      AND (perm.level = 'agency' OR perm.key = perm.module || '.view' OR EXISTS (SELECT 1 FROM ms WHERE app.membership_grants(ms.id, perm.module || '.view')))
      -- Locked for onboarding: the client's own people get Client onboarding only.
      AND (NOT sa.locked OR perm.module = 'onboarding' OR EXISTS (SELECT 1 FROM ms WHERE ms.wide))));
END
$function$;
--> statement-breakpoint

-- The agency's team locks or opens an account. Locking: people who can create client accounts (like who manages it),
-- managed client accounts only. Opening by hand: also the team's people who edit projects in the account.
CREATE FUNCTION app.set_onboarding_lock(p_sub_account_id uuid, p_lock text) RETURNS void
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
  IF NOT (app.can_agency_on(s.agency_id, s.id, 'sub_accounts.create')
          OR (p_lock = 'open' AND (app.is_agency_member(s.agency_id) OR app.platform_sub_access(s.id)) AND app.can(s.id, 'projects.edit'))) THEN
    RAISE EXCEPTION 'only your agency''s team can lock or unlock onboarding' USING ERRCODE = '42501';
  END IF;
  IF p_lock = 'locked' AND (s.kind <> 'client' OR s.management <> 'managed') THEN
    RAISE EXCEPTION 'only client accounts your agency manages can be locked until onboarding is complete' USING ERRCODE = '22023';
  END IF;
  IF p_lock = s.onboarding_lock THEN RETURN; END IF;
  UPDATE public.sub_accounts SET onboarding_lock = p_lock WHERE id = s.id;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.set_onboarding_lock(uuid, text) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.set_onboarding_lock(uuid, text) TO authenticated;
--> statement-breakpoint

-- The client finished onboarding: the intake is submitted and no onboarding task of the newest open project is left
-- (the app also checks the agency's required steps before calling). Opens a locked account, keeps the first
-- completion time and alerts the team: the newest open project's manager, else the agency's people who edit
-- projects. Asking again changes nothing. Returns {complete, unlocked}.
CREATE FUNCTION app.complete_onboarding(p_sub_account_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  s public.sub_accounts%ROWTYPE;
  v_project uuid;
  v_operator uuid;
  v_users uuid[];
  v_link text;
  v_unlocked boolean;
BEGIN
  SELECT * INTO s FROM public.sub_accounts WHERE id = p_sub_account_id FOR UPDATE;
  IF NOT FOUND OR s.deleted_at IS NOT NULL OR s.status <> 'active' THEN
    RAISE EXCEPTION 'client account not found' USING ERRCODE = 'P0002';
  END IF;
  IF NOT (app.has_module(s.id, 'onboarding') OR app.can(s.id, 'projects.edit')) THEN
    RAISE EXCEPTION 'you can''t finish onboarding in this account' USING ERRCODE = '42501';
  END IF;
  IF s.kind <> 'client' OR s.management <> 'managed' THEN
    RETURN jsonb_build_object('complete', false, 'unlocked', false);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.client_intake i WHERE i.sub_account_id = s.id AND i.status = 'submitted') THEN
    RETURN jsonb_build_object('complete', false, 'unlocked', false);
  END IF;
  SELECT p.id, p.operator_id INTO v_project, v_operator FROM public.projects p
  WHERE p.sub_account_id = s.id AND p.status NOT IN ('closed', 'archived')
  ORDER BY p.created_at DESC LIMIT 1;
  IF v_project IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.project_tasks t WHERE t.project_id = v_project AND t.is_onboarding AND NOT t.done) THEN
    RETURN jsonb_build_object('complete', false, 'unlocked', false);
  END IF;

  v_unlocked := s.onboarding_lock = 'locked';
  IF NOT v_unlocked AND s.onboarding_completed_at IS NOT NULL THEN
    RETURN jsonb_build_object('complete', true, 'unlocked', false);
  END IF;
  UPDATE public.sub_accounts SET onboarding_lock = 'open', onboarding_completed_at = coalesce(onboarding_completed_at, now())
  WHERE id = s.id;

  v_link := '/s/' || s.id || '/dashboard/onboarding?view=responses';
  IF v_operator IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.memberships m WHERE m.agency_id = s.agency_id AND m.user_id = v_operator AND m.status = 'active'
      AND (m.sub_account_id IS NULL OR m.sub_account_id = s.id)) THEN
    v_users := ARRAY[v_operator];
  ELSE
    SELECT array_agg(DISTINCT m.user_id) INTO v_users FROM public.memberships m
    WHERE m.agency_id = s.agency_id AND m.status = 'active' AND m.sub_account_id IS NULL
      AND app.membership_grants(m.id, 'projects.edit');
  END IF;
  INSERT INTO public.team_notifications (agency_id, sub_account_id, user_id, kind, title, body, link)
  SELECT s.agency_id, s.id, u, 'onboarding_complete',
    left(s.name || ' finished onboarding', 200),
    CASE WHEN v_unlocked THEN 'Their answers and files are in. The app is now open for them.' ELSE 'Their answers and files are in.' END,
    v_link
  FROM unnest(coalesce(v_users, '{}'::uuid[])) u
  WHERE NOT EXISTS (
    SELECT 1 FROM public.team_notifications n
    WHERE n.user_id = u AND n.sub_account_id = s.id AND n.kind = 'onboarding_complete' AND n.read_at IS NULL);
  RETURN jsonb_build_object('complete', true, 'unlocked', v_unlocked);
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.complete_onboarding(uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.complete_onboarding(uuid) TO authenticated;
