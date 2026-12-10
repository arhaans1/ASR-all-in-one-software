-- ASR's billing of agencies: a failed renewal pauses the agency's client accounts until it's paid
-- (docs/PAYMENTS.md "Agency billing", docs/HIERARCHY.md "Paused for a failed payment").

-- The same as 0280, plus: while the agency is paused for a failed payment, nobody's membership opens its
-- client accounts (agency-wide or not). Agency pages (app.can_agency) stay open so the owner can pay;
-- platform support access (app.platform_sub_access) and background work (app_service) are unaffected.
CREATE OR REPLACE FUNCTION app.can_uncached(p_sub_account_id uuid, p_key text)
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
           AND (ag.billing_paused_at IS NULL OR ag.billing_paused_at > now())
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

-- The same as 0274, with the same rule (it lists what app.can allows).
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
        AND (ag.billing_paused_at IS NULL OR ag.billing_paused_at > now())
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

-- SaaS client accounts: the grace period's fallback matches the new default (pause straight away).
CREATE OR REPLACE FUNCTION app.client_pause_at(p_agency_id uuid) RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT now() + make_interval(days => coalesce((SELECT a.client_grace_days FROM public.agencies a WHERE a.id = p_agency_id), 0));
$$;
--> statement-breakpoint

-- Server (app_service), from a verified billing webhook, before app.apply_billing_event: a failed renewal
-- (past_due) pauses the agency and keeps the provider's pay link; a charge or an active status (active) and a
-- cancellation (cancelled, which drops the plan to Free) lift the pause. A subscription that never went live
-- (still pending) is never paused. owner_emails is set only when the owners haven't been emailed for this
-- pause yet; the caller marks it with app.agency_billing_pause_emailed once sent.
CREATE FUNCTION app.agency_billing_pause(p_provider text, p_subscription_id text, p_status text, p_pay_url text DEFAULT NULL)
RETURNS TABLE (agency_id uuid, agency_name text, paused boolean, pay_url text, owner_emails text[])
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s record; a record; v_url text;
BEGIN
  IF p_status NOT IN ('active', 'past_due', 'cancelled') THEN RAISE EXCEPTION 'bad status' USING ERRCODE = '22023'; END IF;
  SELECT * INTO s FROM public.agency_subscriptions x WHERE x.provider = p_provider AND x.provider_subscription_id = p_subscription_id FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  IF p_status = 'past_due' THEN
    IF s.status = 'pending' THEN RETURN; END IF;
    v_url := CASE WHEN p_pay_url LIKE 'https://%' AND length(p_pay_url) <= 2000 THEN p_pay_url END;
    UPDATE public.agency_subscriptions x SET pay_url = coalesce(v_url, x.pay_url) WHERE x.agency_id = s.agency_id;
    UPDATE public.agencies g SET billing_paused_at = coalesce(g.billing_paused_at, now()) WHERE g.id = s.agency_id AND g.deleted_at IS NULL
      RETURNING g.id, g.name, g.billing_pause_emailed_at INTO a;
    IF a.id IS NULL THEN RETURN; END IF;
    RETURN QUERY SELECT a.id, a.name, true, coalesce(v_url, s.pay_url),
      CASE WHEN a.billing_pause_emailed_at IS NULL THEN (
        SELECT coalesce(array_agg(DISTINCT p.email), '{}') FROM public.agency_members am JOIN public.profiles p ON p.id = am.user_id
        WHERE am.agency_id = a.id AND am.role = 'owner' AND p.email IS NOT NULL) END;
    RETURN;
  END IF;
  UPDATE public.agency_subscriptions x SET pay_url = NULL WHERE x.agency_id = s.agency_id AND x.pay_url IS NOT NULL;
  UPDATE public.agencies g SET billing_paused_at = NULL, billing_pause_emailed_at = NULL
    WHERE g.id = s.agency_id AND (g.billing_paused_at IS NOT NULL OR g.billing_pause_emailed_at IS NOT NULL);
  RETURN QUERY SELECT g.id, g.name, false, NULL::text, NULL::text[] FROM public.agencies g WHERE g.id = s.agency_id;
END; $$;
--> statement-breakpoint

-- Server (app_service): the owners were emailed the pay link for the current pause.
CREATE FUNCTION app.agency_billing_pause_emailed(p_agency_id uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.agencies SET billing_pause_emailed_at = now() WHERE id = p_agency_id AND billing_paused_at IS NOT NULL;
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.agency_billing_pause(text, text, text, text), app.agency_billing_pause_emailed(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.agency_billing_pause(text, text, text, text), app.agency_billing_pause_emailed(uuid) TO app_service;

--> statement-breakpoint

-- Super admin: the agency list (as in 0273) also says which agencies are paused for a failed payment.
DROP FUNCTION app.platform_agencies();
--> statement-breakpoint
CREATE FUNCTION app.platform_agencies()
 RETURNS TABLE(id uuid, name text, slug text, plan text, created_at timestamp with time zone, sub_accounts integer, members integer, deleted_at timestamp with time zone, branding jsonb, billing_paused_at timestamp with time zone)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
BEGIN
  IF NOT app.is_platform_admin() THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  RETURN QUERY SELECT a.id, a.name, a.slug, a.plan, a.created_at,
    (SELECT count(*)::int FROM public.sub_accounts s WHERE s.agency_id = a.id AND s.deleted_at IS NULL),
    (SELECT count(*)::int FROM public.agency_members m WHERE m.agency_id = a.id),
    a.deleted_at,
    jsonb_strip_nulls(jsonb_build_object('logoUrl', a.branding ->> 'logoUrl', 'primaryColor', a.branding ->> 'primaryColor')),
    a.billing_paused_at
  FROM public.agencies a ORDER BY a.deleted_at IS NOT NULL, a.name;
END; $function$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.platform_agencies() FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.platform_agencies() TO authenticated;
