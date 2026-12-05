-- The access helpers exactly as migration 0273 left them, in schema "legacy", for access-functions.test.ts.
-- Generated from a database migrated to 0273 (pg_get_functiondef), with app.<helper>( renamed to legacy.<helper>(.
SET check_function_bodies = off; -- they call each other; created in name order
CREATE SCHEMA IF NOT EXISTS legacy;
CREATE OR REPLACE FUNCTION legacy.agency_feature_state(p_agency_id uuid, p_feature text)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT coalesce(
    (SELECT o.state FROM public.agency_feature_overrides o WHERE o.agency_id = p_agency_id AND o.feature_key = p_feature),
    (SELECT pf.state FROM public.agencies a JOIN public.plans p ON p.key = a.plan AND p.level = 'agency' JOIN public.plan_features pf ON pf.plan_id = p.id
     WHERE a.id = p_agency_id AND pf.feature_key = p_feature),
    (SELECT f.default_state FROM public.features f WHERE f.key = p_feature),
    'hidden');
$function$;
CREATE OR REPLACE FUNCTION legacy.agency_live(p_agency_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT EXISTS (SELECT 1 FROM public.agencies a WHERE a.id = p_agency_id AND a.deleted_at IS NULL);
$function$;
CREATE OR REPLACE FUNCTION legacy.can(p_sub_account_id uuid, p_key text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  WITH perm AS (SELECT p.key, p.module, p.level, p.superadmin_only FROM public.permissions p WHERE p.key = p_key AND p.level IN ('sub_account', 'agency')),
  sa AS (SELECT s.agency_id, coalesce(s.billing_paused_at <= now(), false) AS paused
         FROM public.sub_accounts s JOIN public.agencies ag ON ag.id = s.agency_id AND ag.deleted_at IS NULL
         WHERE s.id = p_sub_account_id AND s.status = 'active' AND s.deleted_at IS NULL),
  ms AS (SELECT m.id FROM public.memberships m JOIN sa ON sa.agency_id = m.agency_id
         WHERE m.user_id = auth.uid() AND m.status = 'active'
           AND (m.sub_account_id IS NULL OR (m.sub_account_id = p_sub_account_id AND NOT sa.paused)))
  SELECT EXISTS (
    SELECT 1 FROM perm, sa
    WHERE (NOT perm.superadmin_only OR EXISTS (SELECT 1 FROM public.agency_superadmin_keys k WHERE k.agency_id = sa.agency_id AND k.permission_key = perm.key))
      AND (perm.level = 'agency' OR legacy.key_features_enabled(p_sub_account_id, perm.key, perm.module))
      AND EXISTS (SELECT 1 FROM ms WHERE legacy.membership_grants(ms.id, perm.key))
      AND (perm.level = 'agency' OR perm.key = perm.module || '.view' OR EXISTS (SELECT 1 FROM ms WHERE legacy.membership_grants(ms.id, perm.module || '.view'))));
$function$;
CREATE OR REPLACE FUNCTION legacy.can_access_sub_account(p_sub_account_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.sub_accounts s
    WHERE s.id = p_sub_account_id AND legacy.is_agency_member(s.agency_id)
  ) OR legacy.is_sub_account_member(p_sub_account_id) OR legacy.platform_sub_access(p_sub_account_id);
$function$;
CREATE OR REPLACE FUNCTION legacy.can_agency(p_agency_id uuid, p_key text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.permissions p
    JOIN public.memberships m ON m.agency_id = p_agency_id AND m.user_id = auth.uid() AND m.status = 'active' AND m.sub_account_id IS NULL
    WHERE p.key = p_key AND p.level = 'agency'
      AND (NOT p.superadmin_only OR EXISTS (SELECT 1 FROM public.agency_superadmin_keys k WHERE k.agency_id = p_agency_id AND k.permission_key = p.key))
      AND legacy.membership_grants(m.id, p.key));
$function$;
CREATE OR REPLACE FUNCTION legacy.can_host_for(p_sub_account_id uuid, p_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT EXISTS (SELECT 1 FROM public.sub_account_members m WHERE m.sub_account_id = p_sub_account_id AND m.user_id = p_user_id)
      OR EXISTS (SELECT 1 FROM public.agency_members m JOIN public.sub_accounts s ON s.agency_id = m.agency_id
                 WHERE s.id = p_sub_account_id AND m.user_id = p_user_id);
$function$;
CREATE OR REPLACE FUNCTION legacy.can_manage_sub_account(p_sub_account_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT legacy.platform_sub_access(p_sub_account_id) OR legacy.can(p_sub_account_id, 'settings.edit');
$function$;
CREATE OR REPLACE FUNCTION legacy.can_see_profile(p_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT p_user_id = auth.uid()
  OR legacy.is_platform_admin()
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
$function$;
CREATE OR REPLACE FUNCTION legacy.contact_in_scope(p_sub_account_id uuid, p_contact_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT CASE WHEN legacy.data_scope(p_sub_account_id) = 'all' OR legacy.platform_sub_access(p_sub_account_id) THEN true
    ELSE legacy.scope_allows(p_sub_account_id, legacy.contact_users(p_contact_id)) END;
$function$;
CREATE OR REPLACE FUNCTION legacy.contact_users(p_contact_id uuid)
 RETURNS uuid[]
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT array_remove(array_agg(DISTINCT u), NULL) FROM (
    SELECT c.owner_user_id AS u FROM public.contacts c WHERE c.id = p_contact_id
    UNION ALL SELECT a.user_id FROM public.contact_assignees a WHERE a.contact_id = p_contact_id) x;
$function$;
CREATE OR REPLACE FUNCTION legacy.conversation_in_scope(p_conversation_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT EXISTS (SELECT 1 FROM public.conversations c WHERE c.id = p_conversation_id AND legacy.record_in_scope(c.sub_account_id, c.assigned_user_id, c.contact_id));
$function$;
CREATE OR REPLACE FUNCTION legacy.data_scope(p_sub_account_id uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT CASE WHEN bool_or(m.data_scope = 'all') THEN 'all' WHEN bool_or(m.data_scope = 'team') THEN 'team' WHEN bool_or(m.data_scope = 'assigned') THEN 'assigned' END
  FROM public.memberships m JOIN public.sub_accounts s ON s.id = p_sub_account_id AND s.agency_id = m.agency_id
  WHERE m.user_id = auth.uid() AND m.status = 'active' AND (m.sub_account_id IS NULL OR m.sub_account_id = p_sub_account_id);
$function$;
CREATE OR REPLACE FUNCTION legacy.feature_state(p_sub_account_id uuid, p_feature text)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT CASE WHEN legacy.state_rank(own.state) < legacy.state_rank(ent.state) THEN own.state ELSE ent.state END
  FROM public.sub_accounts s
  CROSS JOIN LATERAL (SELECT legacy.agency_feature_state(s.agency_id, p_feature) AS state) ent
  CROSS JOIN LATERAL (SELECT coalesce(
      (SELECT x.state FROM public.sub_account_features x WHERE x.sub_account_id = s.id AND x.feature_key = p_feature),
      (SELECT pf.state FROM public.plan_features pf WHERE pf.plan_id = s.plan_id AND pf.feature_key = p_feature),
      'enabled') AS state) own
  WHERE s.id = p_sub_account_id;
$function$;
CREATE OR REPLACE FUNCTION legacy.has_module(p_sub_account_id uuid, p_module text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT (legacy.platform_sub_access(p_sub_account_id) AND legacy.key_features_enabled(p_sub_account_id, p_module || '.view', p_module)) OR legacy.can(p_sub_account_id, p_module || '.view');
$function$;
CREATE OR REPLACE FUNCTION legacy.has_sub_account_in_agency(p_agency_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.memberships m
    WHERE m.agency_id = p_agency_id AND m.user_id = auth.uid() AND m.sub_account_id IS NOT NULL AND m.status = 'active'
  );
$function$;
CREATE OR REPLACE FUNCTION legacy.in_scope(p_sub_account_id uuid, p_module text, p_owner_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT legacy.data_scope(p_sub_account_id) IS NOT NULL AND legacy.scope_allows(p_sub_account_id, ARRAY[p_owner_user_id]);
$function$;
CREATE OR REPLACE FUNCTION legacy.is_agency_member(p_agency_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT legacy.platform_access(p_agency_id, NULL) OR EXISTS (
    SELECT 1 FROM public.memberships m
    WHERE m.agency_id = p_agency_id AND m.user_id = auth.uid() AND m.sub_account_id IS NULL AND m.status = 'active'
  );
$function$;
CREATE OR REPLACE FUNCTION legacy.is_agency_owner(p_agency_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT legacy.platform_access(p_agency_id, NULL) OR legacy.can_agency(p_agency_id, 'billing.manage');
$function$;
CREATE OR REPLACE FUNCTION legacy.is_platform_admin()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT EXISTS (SELECT 1 FROM public.platform_admins a WHERE a.user_id = auth.uid());
$function$;
CREATE OR REPLACE FUNCTION legacy.is_platform_owner()
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT EXISTS (SELECT 1 FROM public.platform_admins a WHERE a.user_id = auth.uid() AND a.role = 'owner');
$function$;
CREATE OR REPLACE FUNCTION legacy.is_sub_account_admin(p_sub_account_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.memberships m
    WHERE m.sub_account_id = p_sub_account_id AND m.user_id = auth.uid() AND m.status = 'active' AND legacy.membership_grants(m.id, 'settings.edit')
  );
$function$;
CREATE OR REPLACE FUNCTION legacy.is_sub_account_member(p_sub_account_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.memberships m
    WHERE m.sub_account_id = p_sub_account_id AND m.user_id = auth.uid() AND m.status = 'active'
  );
$function$;
CREATE OR REPLACE FUNCTION legacy.key_features_enabled(p_sub_account_id uuid, p_key text, p_module text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT NOT EXISTS (SELECT 1 FROM public.features f WHERE (f.gates = p_module OR f.gates = p_key) AND legacy.feature_state(p_sub_account_id, f.key) <> 'enabled');
$function$;
CREATE OR REPLACE FUNCTION legacy.media_can(p_sub_account_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT p_sub_account_id IS NOT NULL AND (
    legacy.has_module(p_sub_account_id, 'project_studio') OR legacy.has_module(p_sub_account_id, 'funnels')
    OR legacy.has_module(p_sub_account_id, 'conversations') OR legacy.has_module(p_sub_account_id, 'automations')
    OR legacy.has_module(p_sub_account_id, 'social') OR legacy.has_module(p_sub_account_id, 'meta_ads'));
$function$;
CREATE OR REPLACE FUNCTION legacy.membership_grants(p_membership_id uuid, p_key text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT (EXISTS (SELECT 1 FROM public.memberships m JOIN public.role_permissions rp ON rp.role_id = m.role_id WHERE m.id = p_membership_id AND rp.permission_key = p_key)
          OR EXISTS (SELECT 1 FROM public.membership_overrides o WHERE o.membership_id = p_membership_id AND o.permission_key = p_key AND o.effect = 'allow'))
     AND NOT EXISTS (SELECT 1 FROM public.membership_overrides o WHERE o.membership_id = p_membership_id AND o.permission_key = p_key AND o.effect = 'deny');
$function$;
CREATE OR REPLACE FUNCTION legacy.my_permissions(p_sub_account_id uuid)
 RETURNS SETOF text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT p.key FROM public.permissions p WHERE p.level IN ('sub_account', 'agency') AND legacy.can(p_sub_account_id, p.key) ORDER BY p.key;
$function$;
CREATE OR REPLACE FUNCTION legacy.platform_access(p_agency_id uuid, p_sub_account_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT legacy.is_platform_admin() AND legacy.agency_live(p_agency_id)
    AND (p_sub_account_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.sub_accounts s WHERE s.id = p_sub_account_id AND s.deleted_at IS NOT NULL))
    AND EXISTS (
    SELECT 1 FROM public.support_grants g
    WHERE g.platform_user_id = auth.uid() AND g.agency_id = p_agency_id AND g.revoked_at IS NULL AND g.expires_at > now()
      AND (g.sub_account_id IS NULL OR g.sub_account_id = p_sub_account_id));
$function$;
CREATE OR REPLACE FUNCTION legacy.platform_sub_access(p_sub_account_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT coalesce((SELECT legacy.platform_access(s.agency_id, s.id) FROM public.sub_accounts s WHERE s.id = p_sub_account_id), false);
$function$;
CREATE OR REPLACE FUNCTION legacy.record_in_scope(p_sub_account_id uuid, p_owner_user_id uuid, p_contact_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT CASE WHEN legacy.data_scope(p_sub_account_id) = 'all' OR legacy.platform_sub_access(p_sub_account_id) THEN true
    ELSE legacy.scope_allows(p_sub_account_id, array_append(coalesce(legacy.contact_users(p_contact_id), '{}'::uuid[]), p_owner_user_id)) END;
$function$;
CREATE OR REPLACE FUNCTION legacy.scope_allows(p_sub_account_id uuid, p_users uuid[])
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT CASE
    WHEN legacy.platform_sub_access(p_sub_account_id) THEN true
    WHEN d.scope IS NULL THEN false
    WHEN d.scope = 'all' THEN true
    WHEN auth.uid() = ANY (p_users) THEN true
    WHEN d.scope = 'team' THEN EXISTS (
      SELECT 1 FROM public.team_members a JOIN public.team_members b ON b.team_id = a.team_id
      WHERE a.user_id = auth.uid() AND a.sub_account_id = p_sub_account_id AND b.user_id = ANY (p_users))
    ELSE false END
  FROM (SELECT legacy.data_scope(p_sub_account_id) AS scope) d;
$function$;
CREATE OR REPLACE FUNCTION legacy.state_rank(p_state text)
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  SELECT CASE p_state WHEN 'enabled' THEN 2 WHEN 'locked' THEN 1 ELSE 0 END;
$function$;
CREATE OR REPLACE FUNCTION legacy.sub_account_feature_states(p_sub_account_id uuid)
 RETURNS TABLE(feature_key text, state text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT f.key, legacy.feature_state(p_sub_account_id, f.key) FROM public.features f
  WHERE legacy.can_access_sub_account(p_sub_account_id) ORDER BY f.key;
$function$;
GRANT USAGE ON SCHEMA legacy TO authenticated;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA legacy TO authenticated;
RESET check_function_bodies;
