-- Hierarchy phase 3: plans and feature gating. Each feature is enabled, locked (shown with an upgrade
-- prompt) or hidden. Agency entitlement = platform override, else its platform plan, else the default.
-- A client account's state = its own setting, else its client plan, else enabled — never above the
-- entitlement. app.can() now also requires the feature gating a key to be enabled.

ALTER TABLE public.sub_accounts ADD CONSTRAINT sub_accounts_plan_fk FOREIGN KEY (plan_id) REFERENCES public.plans(id) ON DELETE SET NULL;
--> statement-breakpoint

-- ── catalog seed (generated: scripts/permissions-seed.ts features) ──
INSERT INTO public.features (key, label, gates, default_state) VALUES
  ('contacts', 'Contacts', 'contacts', 'enabled'),
  ('opportunities', 'Opportunities', 'opportunities', 'enabled'),
  ('conversations', 'Conversations and broadcasts', 'conversations', 'enabled'),
  ('whatsapp_qr', 'Unofficial WhatsApp (QR)', 'conversations.whatsapp_qr', 'enabled'),
  ('calendars', 'Calendars', 'calendars', 'enabled'),
  ('funnels', 'Pages, funnels and forms', 'funnels', 'enabled'),
  ('automations', 'Automations (workflows)', 'automations', 'enabled'),
  ('payments', 'Payments', 'payments', 'enabled'),
  ('webinars', 'Webinars', 'webinars', 'enabled'),
  ('reporting', 'Reporting', 'reporting', 'enabled'),
  ('courses', 'Courses (memberships)', 'courses', 'enabled'),
  ('community', 'Community', 'community', 'enabled'),
  ('meta_ads', 'Meta Ads', 'meta_ads', 'enabled'),
  ('onboarding', 'Client onboarding', 'onboarding', 'enabled'),
  ('projects', 'Projects', 'projects', 'enabled'),
  ('media', 'Media', 'media', 'enabled'),
  ('project_studio', 'Project Studio', 'project_studio', 'enabled')
ON CONFLICT (key) DO UPDATE SET label = excluded.label, gates = excluded.gates, default_state = excluded.default_state;
--> statement-breakpoint
INSERT INTO public.plans (key, level, name) VALUES
  ('free', 'agency', 'Free'),
  ('starter', 'agency', 'Starter'),
  ('pro', 'agency', 'Pro'),
  ('unlimited', 'agency', 'Unlimited')
ON CONFLICT (key) DO UPDATE SET name = excluded.name;
--> statement-breakpoint
-- ── end catalog seed ──

CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.plans FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.plans FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.plan_features FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.agency_feature_overrides FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.sub_account_features FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.features ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.plans ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.plan_features ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.agency_feature_overrides ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.sub_account_features ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.features, public.plans, public.plan_features, public.agency_feature_overrides, public.sub_account_features FROM anon, authenticated;
--> statement-breakpoint
CREATE POLICY features_select ON public.features FOR SELECT TO authenticated USING (true);
--> statement-breakpoint
CREATE POLICY plans_select ON public.plans FOR SELECT TO authenticated USING (agency_id IS NULL OR app.is_agency_member(agency_id) OR app.has_sub_account_in_agency(agency_id));
--> statement-breakpoint
CREATE POLICY plan_features_select ON public.plan_features FOR SELECT TO authenticated USING (EXISTS (SELECT 1 FROM public.plans p WHERE p.id = plan_id));
--> statement-breakpoint
CREATE POLICY agency_feature_overrides_select ON public.agency_feature_overrides FOR SELECT TO authenticated USING (app.is_agency_member(agency_id));
--> statement-breakpoint
CREATE POLICY sub_account_features_select ON public.sub_account_features FOR SELECT TO authenticated USING (app.can_access_sub_account(sub_account_id));
--> statement-breakpoint

-- ── Feature states ────────────────────────────────────────────────────────────────────
CREATE FUNCTION app.state_rank(p_state text) RETURNS int
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE p_state WHEN 'enabled' THEN 2 WHEN 'locked' THEN 1 ELSE 0 END;
$$;
--> statement-breakpoint
-- What the agency is entitled to: the platform owner's override, else its platform plan, else the default.
CREATE FUNCTION app.agency_feature_state(p_agency_id uuid, p_feature text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(
    (SELECT o.state FROM public.agency_feature_overrides o WHERE o.agency_id = p_agency_id AND o.feature_key = p_feature),
    (SELECT pf.state FROM public.agencies a JOIN public.plans p ON p.key = a.plan AND p.level = 'agency' JOIN public.plan_features pf ON pf.plan_id = p.id
     WHERE a.id = p_agency_id AND pf.feature_key = p_feature),
    (SELECT f.default_state FROM public.features f WHERE f.key = p_feature),
    'hidden');
$$;
--> statement-breakpoint
-- A client account's state: its own setting, else its client plan, else enabled; never above the entitlement.
CREATE FUNCTION app.feature_state(p_sub_account_id uuid, p_feature text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN app.state_rank(own.state) < app.state_rank(ent.state) THEN own.state ELSE ent.state END
  FROM public.sub_accounts s
  CROSS JOIN LATERAL (SELECT app.agency_feature_state(s.agency_id, p_feature) AS state) ent
  CROSS JOIN LATERAL (SELECT coalesce(
      (SELECT x.state FROM public.sub_account_features x WHERE x.sub_account_id = s.id AND x.feature_key = p_feature),
      (SELECT pf.state FROM public.plan_features pf WHERE pf.plan_id = s.plan_id AND pf.feature_key = p_feature),
      'enabled') AS state) own
  WHERE s.id = p_sub_account_id;
$$;
--> statement-breakpoint
-- Every feature gating a permission key (its module, or the key itself) must be enabled.
CREATE FUNCTION app.key_features_enabled(p_sub_account_id uuid, p_key text, p_module text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT NOT EXISTS (SELECT 1 FROM public.features f WHERE (f.gates = p_module OR f.gates = p_key) AND app.feature_state(p_sub_account_id, f.key) <> 'enabled');
$$;
--> statement-breakpoint
-- Each feature's state in a client account (for menus: hide hidden, lock locked).
CREATE FUNCTION app.sub_account_feature_states(p_sub_account_id uuid) RETURNS TABLE (feature_key text, state text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT f.key, app.feature_state(p_sub_account_id, f.key) FROM public.features f
  WHERE app.can_access_sub_account(p_sub_account_id) ORDER BY f.key;
$$;
--> statement-breakpoint

-- app.can() with the feature ceiling (sub-account keys only).
CREATE OR REPLACE FUNCTION app.can(p_sub_account_id uuid, p_key text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH perm AS (SELECT p.key, p.module, p.level, p.superadmin_only FROM public.permissions p WHERE p.key = p_key AND p.level IN ('sub_account', 'agency')),
  sa AS (SELECT s.agency_id FROM public.sub_accounts s WHERE s.id = p_sub_account_id AND s.status = 'active'),
  ms AS (SELECT m.id FROM public.memberships m JOIN sa ON sa.agency_id = m.agency_id
         WHERE m.user_id = auth.uid() AND m.status = 'active' AND (m.sub_account_id IS NULL OR m.sub_account_id = p_sub_account_id))
  SELECT EXISTS (
    SELECT 1 FROM perm, sa
    WHERE (NOT perm.superadmin_only OR EXISTS (SELECT 1 FROM public.agency_superadmin_keys k WHERE k.agency_id = sa.agency_id AND k.permission_key = perm.key))
      AND (perm.level = 'agency' OR app.key_features_enabled(p_sub_account_id, perm.key, perm.module))
      AND EXISTS (SELECT 1 FROM ms WHERE app.membership_grants(ms.id, perm.key))
      AND (perm.level = 'agency' OR perm.key = perm.module || '.view' OR EXISTS (SELECT 1 FROM ms WHERE app.membership_grants(ms.id, perm.module || '.view'))));
$$;
--> statement-breakpoint
-- Platform admins keep their access to tenant data until phase 5, but not to hidden or locked features.
CREATE OR REPLACE FUNCTION app.has_module(p_sub_account_id uuid, p_module text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT (app.is_platform_admin() AND app.key_features_enabled(p_sub_account_id, p_module || '.view', p_module)) OR app.can(p_sub_account_id, p_module || '.view');
$$;
--> statement-breakpoint

-- ── Changing plans and features (checked) ───────────────────────────────────────────────
-- Platform owner: an agency's entitlement for one feature (null = back to its plan).
CREATE FUNCTION app.set_agency_feature(p_agency_id uuid, p_feature text, p_state text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.is_platform_owner() THEN RAISE EXCEPTION 'only the platform owner can change an agency''s entitlements' USING ERRCODE = '42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.features WHERE key = p_feature) THEN RAISE EXCEPTION 'unknown feature' USING ERRCODE = '22023'; END IF;
  IF p_state IS NULL THEN
    DELETE FROM public.agency_feature_overrides WHERE agency_id = p_agency_id AND feature_key = p_feature;
    RETURN;
  END IF;
  IF p_state NOT IN ('enabled', 'locked', 'hidden') THEN RAISE EXCEPTION 'invalid' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.agency_feature_overrides (agency_id, feature_key, state, set_by) VALUES (p_agency_id, p_feature, p_state, auth.uid())
  ON CONFLICT (agency_id, feature_key) DO UPDATE SET state = excluded.state, set_by = excluded.set_by;
END; $$;
--> statement-breakpoint
-- Agency: create or update a client plan.
CREATE FUNCTION app.save_client_plan(p_agency_id uuid, p_plan_id uuid, p_name text, p_price int, p_currency text, p_interval text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_id uuid;
BEGIN
  IF NOT (app.is_platform_owner() OR app.can_agency(p_agency_id, 'saas_plans.manage')) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF length(trim(coalesce(p_name, ''))) = 0 OR length(p_name) > 60 THEN RAISE EXCEPTION 'name the plan' USING ERRCODE = '22023'; END IF;
  IF p_price < 0 OR p_interval NOT IN ('month', 'year', 'one_time') OR p_currency !~ '^[A-Z]{3}$' THEN RAISE EXCEPTION 'invalid' USING ERRCODE = '22023'; END IF;
  IF p_plan_id IS NULL THEN
    INSERT INTO public.plans (level, agency_id, name, price, currency, interval) VALUES ('sub_account', p_agency_id, trim(p_name), p_price, p_currency, p_interval) RETURNING id INTO v_id;
  ELSE
    UPDATE public.plans SET name = trim(p_name), price = p_price, currency = p_currency, interval = p_interval
    WHERE id = p_plan_id AND agency_id = p_agency_id AND level = 'sub_account' RETURNING id INTO v_id;
    IF v_id IS NULL THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
  END IF;
  RETURN v_id;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.delete_client_plan(p_plan_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE p record;
BEGIN
  SELECT * INTO p FROM public.plans WHERE id = p_plan_id AND level = 'sub_account';
  IF NOT FOUND OR NOT (app.is_platform_owner() OR app.can_agency(p.agency_id, 'saas_plans.manage')) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF EXISTS (SELECT 1 FROM public.sub_accounts WHERE plan_id = p_plan_id) THEN RAISE EXCEPTION 'move client accounts off this plan first' USING ERRCODE = '23503'; END IF;
  DELETE FROM public.plans WHERE id = p_plan_id;
END; $$;
--> statement-breakpoint
-- A feature's state in a plan: a client plan (agency; never above its entitlement) or a platform plan (platform owner).
CREATE FUNCTION app.set_plan_feature(p_plan_id uuid, p_feature text, p_state text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE p record;
BEGIN
  SELECT * INTO p FROM public.plans WHERE id = p_plan_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
  IF p.level = 'agency' AND NOT app.is_platform_owner() THEN RAISE EXCEPTION 'only the platform owner can change platform plans' USING ERRCODE = '42501'; END IF;
  IF p.level = 'sub_account' AND NOT (app.is_platform_owner() OR app.can_agency(p.agency_id, 'saas_plans.manage')) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.features WHERE key = p_feature) THEN RAISE EXCEPTION 'unknown feature' USING ERRCODE = '22023'; END IF;
  IF p_state IS NULL THEN
    DELETE FROM public.plan_features WHERE plan_id = p_plan_id AND feature_key = p_feature;
    RETURN;
  END IF;
  IF p_state NOT IN ('enabled', 'locked', 'hidden') THEN RAISE EXCEPTION 'invalid' USING ERRCODE = '22023'; END IF;
  IF p.level = 'sub_account' AND app.state_rank(p_state) > app.state_rank(app.agency_feature_state(p.agency_id, p_feature)) THEN
    RAISE EXCEPTION 'that''s above your agency''s plan for this feature' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.plan_features (plan_id, feature_key, state) VALUES (p_plan_id, p_feature, p_state)
  ON CONFLICT (plan_id, feature_key) DO UPDATE SET state = excluded.state;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.set_sub_account_plan(p_sub_account_id uuid, p_plan_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s record;
BEGIN
  SELECT * INTO s FROM public.sub_accounts WHERE id = p_sub_account_id;
  IF NOT FOUND OR NOT (app.is_platform_owner() OR app.can_agency(s.agency_id, 'saas_plans.manage')) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF p_plan_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.plans WHERE id = p_plan_id AND agency_id = s.agency_id AND level = 'sub_account') THEN
    RAISE EXCEPTION 'pick one of your client plans' USING ERRCODE = '22023';
  END IF;
  UPDATE public.sub_accounts SET plan_id = p_plan_id WHERE id = p_sub_account_id;
END; $$;
--> statement-breakpoint
-- One client account's own state for a feature (null = follow its plan); never above the entitlement.
CREATE FUNCTION app.set_sub_account_feature(p_sub_account_id uuid, p_feature text, p_state text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s record;
BEGIN
  SELECT * INTO s FROM public.sub_accounts WHERE id = p_sub_account_id;
  IF NOT FOUND OR NOT (app.is_platform_owner() OR app.can_agency(s.agency_id, 'saas_plans.manage')) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.features WHERE key = p_feature) THEN RAISE EXCEPTION 'unknown feature' USING ERRCODE = '22023'; END IF;
  IF p_state IS NULL THEN
    DELETE FROM public.sub_account_features WHERE sub_account_id = p_sub_account_id AND feature_key = p_feature;
    RETURN;
  END IF;
  IF p_state NOT IN ('enabled', 'locked', 'hidden') THEN RAISE EXCEPTION 'invalid' USING ERRCODE = '22023'; END IF;
  IF app.state_rank(p_state) > app.state_rank(app.agency_feature_state(s.agency_id, p_feature)) THEN
    RAISE EXCEPTION 'that''s above your agency''s plan for this feature' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.sub_account_features (agency_id, sub_account_id, feature_key, state) VALUES (s.agency_id, p_sub_account_id, p_feature, p_state)
  ON CONFLICT (sub_account_id, feature_key) DO UPDATE SET state = excluded.state;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.state_rank(text), app.agency_feature_state(uuid, text), app.feature_state(uuid, text), app.key_features_enabled(uuid, text, text), app.sub_account_feature_states(uuid),
  app.set_agency_feature(uuid, text, text), app.save_client_plan(uuid, uuid, text, int, text, text), app.delete_client_plan(uuid), app.set_plan_feature(uuid, text, text),
  app.set_sub_account_plan(uuid, uuid), app.set_sub_account_feature(uuid, text, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.sub_account_feature_states(uuid), app.set_agency_feature(uuid, text, text), app.save_client_plan(uuid, uuid, text, int, text, text),
  app.delete_client_plan(uuid), app.set_plan_feature(uuid, text, text), app.set_sub_account_plan(uuid, uuid), app.set_sub_account_feature(uuid, text, text) TO authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.feature_state(uuid, text), app.agency_feature_state(uuid, text) TO authenticated, app_service;
