-- Speed: the access helpers that RLS policies call on every row (docs/ARCHITECTURE.md "Performance").
-- No permission changes: every function keeps its signature, owner, grants, SECURITY DEFINER and search_path,
-- and returns exactly what it did before (packages/core/test/access-functions.test.ts compares them with the
-- 0273 versions for every user, place and key).
--
-- 1. The helpers become plpgsql with the same single statement as their body. As `LANGUAGE sql` functions with
--    `SET search_path` they could never be inlined, and Postgres re-planned every nested call (has_module -> can
--    -> key_features_enabled -> feature_state -> agency_feature_state...) once per row; plpgsql keeps their plans
--    for the session. Measured on 800 contacts: count(*) 1.2 s -> ~0.1 s.
-- 2. app.my_permissions, app.sub_account_feature_states and app.feature_state are set-based: memberships, grants
--    and feature states are read once instead of once per key or feature (my_permissions 36 ms -> ~3 ms).
-- 3. app.state_rank drops its (unused) search_path setting so the planner can inline it.
-- 4. Policies that called auth.uid() per row use (SELECT auth.uid()), evaluated once per statement.
-- No new indexes: the hot lookups (memberships by user/agency/sub-account, role_permissions, overrides, feature
-- tables) already have them.

CREATE OR REPLACE FUNCTION app.agency_feature_state(p_agency_id uuid, p_feature text)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN (
  SELECT coalesce(
    (SELECT o.state FROM public.agency_feature_overrides o WHERE o.agency_id = p_agency_id AND o.feature_key = p_feature),
    (SELECT pf.state FROM public.agencies a JOIN public.plans p ON p.key = a.plan AND p.level = 'agency' JOIN public.plan_features pf ON pf.plan_id = p.id
     WHERE a.id = p_agency_id AND pf.feature_key = p_feature),
    (SELECT f.default_state FROM public.features f WHERE f.key = p_feature),
    'hidden'));
END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.agency_live(p_agency_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN (
  SELECT EXISTS (SELECT 1 FROM public.agencies a WHERE a.id = p_agency_id AND a.deleted_at IS NULL));
END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.can(p_sub_account_id uuid, p_key text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN (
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
      AND (perm.level = 'agency' OR app.key_features_enabled(p_sub_account_id, perm.key, perm.module))
      AND EXISTS (SELECT 1 FROM ms WHERE app.membership_grants(ms.id, perm.key))
      AND (perm.level = 'agency' OR perm.key = perm.module || '.view' OR EXISTS (SELECT 1 FROM ms WHERE app.membership_grants(ms.id, perm.module || '.view')))));
END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.can_access_sub_account(p_sub_account_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN (
  SELECT EXISTS (
    SELECT 1 FROM public.sub_accounts s
    WHERE s.id = p_sub_account_id AND app.is_agency_member(s.agency_id)
  ) OR app.is_sub_account_member(p_sub_account_id) OR app.platform_sub_access(p_sub_account_id));
END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.can_agency(p_agency_id uuid, p_key text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN (
  SELECT EXISTS (
    SELECT 1 FROM public.permissions p
    JOIN public.memberships m ON m.agency_id = p_agency_id AND m.user_id = auth.uid() AND m.status = 'active' AND m.sub_account_id IS NULL
    WHERE p.key = p_key AND p.level = 'agency'
      AND (NOT p.superadmin_only OR EXISTS (SELECT 1 FROM public.agency_superadmin_keys k WHERE k.agency_id = p_agency_id AND k.permission_key = p.key))
      AND app.membership_grants(m.id, p.key)));
END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.can_host_for(p_sub_account_id uuid, p_user_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN (
  SELECT EXISTS (SELECT 1 FROM public.sub_account_members m WHERE m.sub_account_id = p_sub_account_id AND m.user_id = p_user_id)
      OR EXISTS (SELECT 1 FROM public.agency_members m JOIN public.sub_accounts s ON s.agency_id = m.agency_id
                 WHERE s.id = p_sub_account_id AND m.user_id = p_user_id));
END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.can_manage_sub_account(p_sub_account_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN (
  SELECT app.platform_sub_access(p_sub_account_id) OR app.can(p_sub_account_id, 'settings.edit'));
END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.can_see_profile(p_user_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN (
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
  ));
END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.contact_in_scope(p_sub_account_id uuid, p_contact_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN (
  SELECT CASE WHEN app.data_scope(p_sub_account_id) = 'all' OR app.platform_sub_access(p_sub_account_id) THEN true
    ELSE app.scope_allows(p_sub_account_id, app.contact_users(p_contact_id)) END);
END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.contact_users(p_contact_id uuid)
 RETURNS uuid[]
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN (
  SELECT array_remove(array_agg(DISTINCT u), NULL) FROM (
    SELECT c.owner_user_id AS u FROM public.contacts c WHERE c.id = p_contact_id
    UNION ALL SELECT a.user_id FROM public.contact_assignees a WHERE a.contact_id = p_contact_id) x);
END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.conversation_in_scope(p_conversation_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN (
  SELECT EXISTS (SELECT 1 FROM public.conversations c WHERE c.id = p_conversation_id AND app.record_in_scope(c.sub_account_id, c.assigned_user_id, c.contact_id)));
END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.data_scope(p_sub_account_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN (
  SELECT CASE WHEN bool_or(m.data_scope = 'all') THEN 'all' WHEN bool_or(m.data_scope = 'team') THEN 'team' WHEN bool_or(m.data_scope = 'assigned') THEN 'assigned' END
  FROM public.memberships m JOIN public.sub_accounts s ON s.id = p_sub_account_id AND s.agency_id = m.agency_id
  WHERE m.user_id = auth.uid() AND m.status = 'active' AND (m.sub_account_id IS NULL OR m.sub_account_id = p_sub_account_id));
END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.has_module(p_sub_account_id uuid, p_module text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN (
  SELECT (app.platform_sub_access(p_sub_account_id) AND app.key_features_enabled(p_sub_account_id, p_module || '.view', p_module)) OR app.can(p_sub_account_id, p_module || '.view'));
END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.has_sub_account_in_agency(p_agency_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN (
  SELECT EXISTS (
    SELECT 1 FROM public.memberships m
    WHERE m.agency_id = p_agency_id AND m.user_id = auth.uid() AND m.sub_account_id IS NOT NULL AND m.status = 'active'
  ));
END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.in_scope(p_sub_account_id uuid, p_module text, p_owner_user_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN (
  SELECT app.data_scope(p_sub_account_id) IS NOT NULL AND app.scope_allows(p_sub_account_id, ARRAY[p_owner_user_id]));
END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.is_agency_member(p_agency_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN (
  SELECT app.platform_access(p_agency_id, NULL) OR EXISTS (
    SELECT 1 FROM public.memberships m
    WHERE m.agency_id = p_agency_id AND m.user_id = auth.uid() AND m.sub_account_id IS NULL AND m.status = 'active'
  ));
END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.is_agency_owner(p_agency_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN (
  SELECT app.platform_access(p_agency_id, NULL) OR app.can_agency(p_agency_id, 'billing.manage'));
END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.is_platform_admin()
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN (
  SELECT EXISTS (SELECT 1 FROM public.platform_admins a WHERE a.user_id = auth.uid()));
END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.is_platform_owner()
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN (
  SELECT EXISTS (SELECT 1 FROM public.platform_admins a WHERE a.user_id = auth.uid() AND a.role = 'owner'));
END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.is_sub_account_admin(p_sub_account_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN (
  SELECT EXISTS (
    SELECT 1 FROM public.memberships m
    WHERE m.sub_account_id = p_sub_account_id AND m.user_id = auth.uid() AND m.status = 'active' AND app.membership_grants(m.id, 'settings.edit')
  ));
END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.is_sub_account_member(p_sub_account_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN (
  SELECT EXISTS (
    SELECT 1 FROM public.memberships m
    WHERE m.sub_account_id = p_sub_account_id AND m.user_id = auth.uid() AND m.status = 'active'
  ));
END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.key_features_enabled(p_sub_account_id uuid, p_key text, p_module text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN (
  SELECT NOT EXISTS (SELECT 1 FROM public.features f WHERE (f.gates = p_module OR f.gates = p_key) AND app.feature_state(p_sub_account_id, f.key) <> 'enabled'));
END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.media_can(p_sub_account_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
BEGIN
  RETURN (
  SELECT p_sub_account_id IS NOT NULL AND (
    app.has_module(p_sub_account_id, 'project_studio') OR app.has_module(p_sub_account_id, 'funnels')
    OR app.has_module(p_sub_account_id, 'conversations') OR app.has_module(p_sub_account_id, 'automations')
    OR app.has_module(p_sub_account_id, 'social') OR app.has_module(p_sub_account_id, 'meta_ads')));
END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.membership_grants(p_membership_id uuid, p_key text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN (
  SELECT (EXISTS (SELECT 1 FROM public.memberships m JOIN public.role_permissions rp ON rp.role_id = m.role_id WHERE m.id = p_membership_id AND rp.permission_key = p_key)
          OR EXISTS (SELECT 1 FROM public.membership_overrides o WHERE o.membership_id = p_membership_id AND o.permission_key = p_key AND o.effect = 'allow'))
     AND NOT EXISTS (SELECT 1 FROM public.membership_overrides o WHERE o.membership_id = p_membership_id AND o.permission_key = p_key AND o.effect = 'deny'));
END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.platform_access(p_agency_id uuid, p_sub_account_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN (
  SELECT app.is_platform_admin() AND app.agency_live(p_agency_id)
    AND (p_sub_account_id IS NULL OR NOT EXISTS (SELECT 1 FROM public.sub_accounts s WHERE s.id = p_sub_account_id AND s.deleted_at IS NOT NULL))
    AND EXISTS (
    SELECT 1 FROM public.support_grants g
    WHERE g.platform_user_id = auth.uid() AND g.agency_id = p_agency_id AND g.revoked_at IS NULL AND g.expires_at > now()
      AND (g.sub_account_id IS NULL OR g.sub_account_id = p_sub_account_id)));
END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.platform_sub_access(p_sub_account_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN (
  SELECT coalesce((SELECT app.platform_access(s.agency_id, s.id) FROM public.sub_accounts s WHERE s.id = p_sub_account_id), false));
END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.record_in_scope(p_sub_account_id uuid, p_owner_user_id uuid, p_contact_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN (
  SELECT CASE WHEN app.data_scope(p_sub_account_id) = 'all' OR app.platform_sub_access(p_sub_account_id) THEN true
    ELSE app.scope_allows(p_sub_account_id, array_append(coalesce(app.contact_users(p_contact_id), '{}'::uuid[]), p_owner_user_id)) END);
END
$function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.scope_allows(p_sub_account_id uuid, p_users uuid[])
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN (
  SELECT CASE
    WHEN app.platform_sub_access(p_sub_account_id) THEN true
    WHEN d.scope IS NULL THEN false
    WHEN d.scope = 'all' THEN true
    WHEN auth.uid() = ANY (p_users) THEN true
    WHEN d.scope = 'team' THEN EXISTS (
      SELECT 1 FROM public.team_members a JOIN public.team_members b ON b.team_id = a.team_id
      WHERE a.user_id = auth.uid() AND a.sub_account_id = p_sub_account_id AND b.user_id = ANY (p_users))
    ELSE false END
  FROM (SELECT app.data_scope(p_sub_account_id) AS scope) d);
END
$function$;
--> statement-breakpoint

-- A client account's state for one feature: the same rules as before, without calling app.agency_feature_state.
CREATE OR REPLACE FUNCTION app.feature_state(p_sub_account_id uuid, p_feature text)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN (
    SELECT CASE WHEN app.state_rank(own.state) < app.state_rank(ent.state) THEN own.state ELSE ent.state END
    FROM public.sub_accounts s
    CROSS JOIN LATERAL (SELECT coalesce(
        (SELECT o.state FROM public.agency_feature_overrides o WHERE o.agency_id = s.agency_id AND o.feature_key = p_feature),
        (SELECT pf.state FROM public.agencies a JOIN public.plans p ON p.key = a.plan AND p.level = 'agency' JOIN public.plan_features pf ON pf.plan_id = p.id
         WHERE a.id = s.agency_id AND pf.feature_key = p_feature),
        (SELECT f.default_state FROM public.features f WHERE f.key = p_feature),
        'hidden') AS state) ent
    CROSS JOIN LATERAL (SELECT coalesce(
        (SELECT x.state FROM public.sub_account_features x WHERE x.sub_account_id = s.id AND x.feature_key = p_feature),
        (SELECT pf.state FROM public.plan_features pf WHERE pf.plan_id = s.plan_id AND pf.feature_key = p_feature),
        'enabled') AS state) own
    WHERE s.id = p_sub_account_id);
END
$function$;
--> statement-breakpoint

-- Every feature's state in a client account, in one pass over the features (was one app.feature_state call each).
CREATE OR REPLACE FUNCTION app.sub_account_feature_states(p_sub_account_id uuid)
 RETURNS TABLE(feature_key text, state text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF NOT app.can_access_sub_account(p_sub_account_id) THEN RETURN; END IF;
  RETURN QUERY
    SELECT f.key,
      CASE WHEN s.id IS NULL THEN NULL::text
           WHEN app.state_rank(own.state) < app.state_rank(ent.state) THEN own.state ELSE ent.state END
    FROM public.features f
    LEFT JOIN public.sub_accounts s ON s.id = p_sub_account_id
    CROSS JOIN LATERAL (SELECT coalesce(
        (SELECT o.state FROM public.agency_feature_overrides o WHERE o.agency_id = s.agency_id AND o.feature_key = f.key),
        (SELECT pf.state FROM public.agencies a JOIN public.plans p ON p.key = a.plan AND p.level = 'agency' JOIN public.plan_features pf ON pf.plan_id = p.id
         WHERE a.id = s.agency_id AND pf.feature_key = f.key),
        f.default_state,
        'hidden') AS state) ent
    CROSS JOIN LATERAL (SELECT coalesce(
        (SELECT x.state FROM public.sub_account_features x WHERE x.sub_account_id = s.id AND x.feature_key = f.key),
        (SELECT pf.state FROM public.plan_features pf WHERE pf.plan_id = s.plan_id AND pf.feature_key = f.key),
        'enabled') AS state) own
    ORDER BY f.key;
END
$function$;
--> statement-breakpoint

-- Everything the signed-in user may do in a sub-account, set-based: the same ceiling as app.can() for every key,
-- with the memberships, their grants and the feature states read once instead of once per key.
CREATE OR REPLACE FUNCTION app.my_permissions(p_sub_account_id uuid)
 RETURNS SETOF text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  RETURN QUERY
    WITH sa AS (
      SELECT s.agency_id, s.plan_id, coalesce(s.billing_paused_at <= now(), false) AS paused
      FROM public.sub_accounts s JOIN public.agencies ag ON ag.id = s.agency_id AND ag.deleted_at IS NULL
      WHERE s.id = p_sub_account_id AND s.status = 'active' AND s.deleted_at IS NULL),
    ms AS (
      SELECT m.id, m.role_id FROM public.memberships m JOIN sa ON sa.agency_id = m.agency_id
      WHERE m.user_id = auth.uid() AND m.status = 'active'
        AND (m.sub_account_id IS NULL OR (m.sub_account_id = p_sub_account_id AND NOT sa.paused))),
    -- Keys at least one membership grants: (its role's keys + its allow overrides) - its deny overrides.
    granted AS (
      SELECT DISTINCT g.key FROM ms CROSS JOIN LATERAL (
        (SELECT rp.permission_key AS key FROM public.role_permissions rp WHERE rp.role_id = ms.role_id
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

ALTER FUNCTION app.state_rank(text) RESET search_path;
--> statement-breakpoint

ALTER POLICY api_tokens_insert ON public.api_tokens WITH CHECK ((app.can_manage_sub_account(sub_account_id) AND (user_id = ( SELECT auth.uid() AS uid))));
--> statement-breakpoint
ALTER POLICY community_comments_delete ON public.community_comments USING ((app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate'::text) OR (author_user_id = ( SELECT auth.uid() AS uid))));
--> statement-breakpoint
ALTER POLICY community_comments_insert ON public.community_comments WITH CHECK ((app.has_module(sub_account_id, 'community'::text) AND (author_user_id = ( SELECT auth.uid() AS uid)) AND (author_contact_id IS NULL)));
--> statement-breakpoint
ALTER POLICY community_posts_delete ON public.community_posts USING ((app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate'::text) OR (author_user_id = ( SELECT auth.uid() AS uid))));
--> statement-breakpoint
ALTER POLICY community_posts_insert ON public.community_posts WITH CHECK ((app.has_module(sub_account_id, 'community'::text) AND (author_user_id = ( SELECT auth.uid() AS uid)) AND (author_contact_id IS NULL) AND (comment_count = 0) AND (like_count = 0)));
--> statement-breakpoint
ALTER POLICY community_posts_update ON public.community_posts USING ((app.can_manage_sub_account(sub_account_id) OR app.can(sub_account_id, 'community.moderate'::text) OR (author_user_id = ( SELECT auth.uid() AS uid)))) WITH CHECK (app.has_module(sub_account_id, 'community'::text));
--> statement-breakpoint
ALTER POLICY contact_assignees_select ON public.contact_assignees USING ((app.has_module(sub_account_id, 'contacts'::text) AND ((user_id = ( SELECT auth.uid() AS uid)) OR app.contact_in_scope(sub_account_id, contact_id))));
--> statement-breakpoint
ALTER POLICY contact_tasks_insert ON public.contact_tasks WITH CHECK ((app.has_module(sub_account_id, 'contacts'::text) AND app.contact_in_scope(sub_account_id, contact_id) AND (created_by = ( SELECT auth.uid() AS uid))));
--> statement-breakpoint
ALTER POLICY impersonation_sessions_select ON public.impersonation_sessions USING (((impersonator_user_id = ( SELECT auth.uid() AS uid)) OR app.can_agency(agency_id, 'team.manage'::text)));
--> statement-breakpoint
ALTER POLICY lesson_comments_delete ON public.lesson_comments USING ((app.can(sub_account_id, 'courses.edit'::text) OR (author_user_id = ( SELECT auth.uid() AS uid))));
--> statement-breakpoint
ALTER POLICY lesson_comments_insert ON public.lesson_comments WITH CHECK ((app.can(sub_account_id, 'courses.edit'::text) AND (author_user_id = ( SELECT auth.uid() AS uid)) AND (author_contact_id IS NULL) AND ((parent_id IS NULL) OR (EXISTS ( SELECT 1
   FROM lesson_comments p
  WHERE ((p.id = lesson_comments.parent_id) AND (p.lesson_id = lesson_comments.lesson_id) AND (p.parent_id IS NULL)))))));
--> statement-breakpoint
ALTER POLICY media_assets_insert ON public.media_assets WITH CHECK ((app.media_can(sub_account_id) AND (created_by = ( SELECT auth.uid() AS uid)) AND (NOT generated) AND (job_id IS NULL) AND (role IS NULL) AND (quality IS NULL) AND (draft_path IS NULL) AND (deleted_at IS NULL)));
--> statement-breakpoint
ALTER POLICY memberships_select ON public.memberships USING (((user_id = ( SELECT auth.uid() AS uid)) OR
CASE
    WHEN (sub_account_id IS NULL) THEN app.is_agency_member(agency_id)
    ELSE app.can_manage_sub_account(sub_account_id)
END));
--> statement-breakpoint
ALTER POLICY message_snippets_insert ON public.message_snippets WITH CHECK ((app.can(sub_account_id, 'conversations.send'::text) AND (created_by = ( SELECT auth.uid() AS uid))));
--> statement-breakpoint
ALTER POLICY messages_insert ON public.messages WITH CHECK ((app.has_module(sub_account_id, 'conversations'::text) AND app.conversation_in_scope(conversation_id) AND (direction = ANY (ARRAY['outbound'::text, 'note'::text])) AND (sent_by = ( SELECT auth.uid() AS uid)) AND ((status = ANY (ARRAY['queued'::text, 'sent'::text])) OR ((status = 'scheduled'::text) AND (direction = 'outbound'::text) AND (scheduled_for > now())))));
--> statement-breakpoint
ALTER POLICY messaging_channels_own_qr_delete ON public.messaging_channels USING (((kind = 'whatsapp_qr'::text) AND (owner_user_id = ( SELECT auth.uid() AS uid)) AND app.can(sub_account_id, 'conversations.send'::text)));
--> statement-breakpoint
ALTER POLICY messaging_channels_own_qr_insert ON public.messaging_channels WITH CHECK (((kind = 'whatsapp_qr'::text) AND (owner_user_id = ( SELECT auth.uid() AS uid)) AND app.can(sub_account_id, 'conversations.send'::text)));
--> statement-breakpoint
ALTER POLICY refunds_insert ON public.refunds WITH CHECK ((app.can(sub_account_id, 'payments.refund'::text) AND (source = 'app'::text) AND (status = 'pending'::text) AND (requested_by = ( SELECT auth.uid() AS uid)) AND (provider_refund_id IS NULL) AND (error IS NULL)));
--> statement-breakpoint
ALTER POLICY reputation_requests_insert ON public.reputation_requests WITH CHECK ((app.can(sub_account_id, 'reputation.send'::text) AND (sent_by = ( SELECT auth.uid() AS uid))));
--> statement-breakpoint
ALTER POLICY social_accounts_insert ON public.social_accounts WITH CHECK ((app.can(sub_account_id, 'social.manage'::text) AND (connected_by = ( SELECT auth.uid() AS uid))));
--> statement-breakpoint
ALTER POLICY social_posts_insert ON public.social_posts WITH CHECK ((app.can(sub_account_id, 'social.create'::text) AND (created_by = ( SELECT auth.uid() AS uid))));
--> statement-breakpoint
ALTER POLICY support_grants_select ON public.support_grants USING ((app.is_agency_member(agency_id) OR (platform_user_id = ( SELECT auth.uid() AS uid)) OR ((kind = 'owner_visit'::text) AND (sub_account_id IS NOT NULL) AND app.can_manage_sub_account(sub_account_id))));
--> statement-breakpoint
ALTER POLICY team_members_select ON public.team_members USING ((app.can(sub_account_id, 'users.view'::text) OR (user_id = ( SELECT auth.uid() AS uid)) OR app.platform_sub_access(sub_account_id)));
--> statement-breakpoint
ALTER POLICY team_notifications_select ON public.team_notifications USING (((user_id = ( SELECT auth.uid() AS uid)) AND app.can_access_sub_account(sub_account_id)));
--> statement-breakpoint
ALTER POLICY team_notifications_update ON public.team_notifications USING (((user_id = ( SELECT auth.uid() AS uid)) AND app.can_access_sub_account(sub_account_id))) WITH CHECK (((user_id = ( SELECT auth.uid() AS uid)) AND app.can_access_sub_account(sub_account_id)));
--> statement-breakpoint
ALTER POLICY upgrade_requests_select ON public.upgrade_requests USING ((app.is_agency_member(agency_id) OR ((requested_by = ( SELECT auth.uid() AS uid)) AND app.can_access_sub_account(sub_account_id))));
