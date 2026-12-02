-- Hierarchy phase 4: onboarding. Three paths create a client account, apply its plan, and invite its
-- owner on the existing invitation flow: manual (agency), from a snapshot, and after a paid
-- checkout of a product tagged with a client plan. See docs/HIERARCHY.md.

ALTER TABLE public.products ADD CONSTRAINT products_saas_plan_fk FOREIGN KEY (saas_plan_id) REFERENCES public.plans(id) ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE public.plans ADD CONSTRAINT plans_snapshot_fk FOREIGN KEY (snapshot_id) REFERENCES public.snapshots(id) ON DELETE SET NULL;
--> statement-breakpoint
-- Deleting a snapshot is a soft delete (kept for the audit trail; hidden everywhere).
ALTER TABLE public.snapshots ADD COLUMN deleted_at timestamp with time zone;
--> statement-breakpoint
ALTER TABLE public.invitations ADD CONSTRAINT invitations_membership_role_check CHECK (membership_role IS NULL OR (membership_role = 'sub_owner' AND sub_account_id IS NOT NULL));
--> statement-breakpoint

CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.snapshots FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.upgrade_requests FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.snapshots FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.client_onboardings FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.upgrade_requests FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.snapshots ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.client_onboardings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.upgrade_requests ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.snapshots, public.client_onboardings, public.upgrade_requests FROM anon, authenticated;
--> statement-breakpoint
CREATE POLICY snapshots_select ON public.snapshots FOR SELECT TO authenticated USING (app.is_agency_member(agency_id));
--> statement-breakpoint
CREATE POLICY client_onboardings_select ON public.client_onboardings FOR SELECT TO authenticated USING (app.is_agency_member(agency_id));
--> statement-breakpoint
CREATE POLICY upgrade_requests_select ON public.upgrade_requests FOR SELECT TO authenticated
  USING (app.is_agency_member(agency_id) OR (requested_by = auth.uid() AND app.can_access_sub_account(sub_account_id)));
--> statement-breakpoint

-- The agency's client-account allowance (mirrors PLANS in packages/core/src/plans.ts; null = unlimited).
CREATE FUNCTION app.agency_sub_account_limit(p_agency_id uuid) RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE a.plan WHEN 'free' THEN 1 WHEN 'starter' THEN 5 WHEN 'pro' THEN 25 ELSE NULL END FROM public.agencies a WHERE a.id = p_agency_id;
$$;
--> statement-breakpoint

-- ── Snapshots (v1) ─────────────────────────────────────────────────────────────────────
-- What each category copies, in insert order. Dependencies are pulled in automatically
-- (a workflow points at forms, pipelines and fields; a funnel at all of them).
CREATE FUNCTION app.snapshot_tables(p_categories text[]) RETURNS text[]
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  WITH c AS (
    SELECT unnest(p_categories) AS k
    UNION SELECT unnest(ARRAY['pages', 'forms', 'workflows', 'pipelines', 'custom_values', 'custom_fields']) WHERE 'funnels' = ANY (p_categories)
    UNION SELECT unnest(ARRAY['forms', 'pipelines', 'custom_fields']) WHERE 'workflows' = ANY (p_categories) OR 'funnels' = ANY (p_categories)
    UNION SELECT 'forms' WHERE 'pages' = ANY (p_categories))
  SELECT array_agg(t ORDER BY o) FROM (VALUES
    ('custom_fields', 'custom_field_definitions', 1), ('custom_values', 'custom_values', 2), ('pipelines', 'pipelines', 3), ('pipelines', 'pipeline_stages', 4),
    ('forms', 'forms', 5), ('pages', 'pages', 6), ('workflows', 'workflows', 7), ('funnels', 'funnels', 8), ('funnels', 'funnel_steps', 9)) v(k, t, o)
  WHERE v.k IN (SELECT k FROM c);
$$;
--> statement-breakpoint

-- Capture a snapshot of one client account.
CREATE FUNCTION app.capture_snapshot(p_agency_id uuid, p_name text, p_description text, p_source_sub_account_id uuid, p_categories text[]) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_tables text[]; t text; v_rows jsonb; v_contents jsonb := '{}'; v_counts jsonb := '{}'; v_id uuid;
BEGIN
  IF NOT (app.is_platform_owner() OR app.can_agency(p_agency_id, 'snapshots.manage')) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.sub_accounts s WHERE s.id = p_source_sub_account_id AND s.agency_id = p_agency_id) THEN RAISE EXCEPTION 'pick one of your client accounts' USING ERRCODE = '22023'; END IF;
  IF length(trim(coalesce(p_name, ''))) = 0 OR length(p_name) > 80 THEN RAISE EXCEPTION 'name the snapshot' USING ERRCODE = '22023'; END IF;
  v_tables := app.snapshot_tables(p_categories);
  IF v_tables IS NULL THEN RAISE EXCEPTION 'pick at least one thing to copy' USING ERRCODE = '22023'; END IF;
  FOREACH t IN ARRAY v_tables LOOP
    EXECUTE format('SELECT coalesce(jsonb_agg(to_jsonb(x)), ''[]''::jsonb) FROM public.%I x WHERE x.sub_account_id = $1', t) INTO v_rows USING p_source_sub_account_id;
    v_contents := v_contents || jsonb_build_object(t, v_rows);
    v_counts := v_counts || jsonb_build_object(t, jsonb_array_length(v_rows));
  END LOOP;
  IF pg_column_size(v_contents) > 5000000 THEN RAISE EXCEPTION 'that account is too big for a snapshot (5 MB)' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.snapshots (agency_id, name, description, source_sub_account_id, contents, counts, created_by)
  VALUES (p_agency_id, trim(p_name), nullif(trim(coalesce(p_description, '')), ''), p_source_sub_account_id, v_contents, v_counts, auth.uid())
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint

CREATE FUNCTION app.delete_snapshot(p_snapshot_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_agency uuid;
BEGIN
  SELECT agency_id INTO v_agency FROM public.snapshots WHERE id = p_snapshot_id;
  IF v_agency IS NULL OR NOT (app.is_platform_owner() OR app.can_agency(v_agency, 'snapshots.manage')) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  UPDATE public.plans SET snapshot_id = NULL WHERE snapshot_id = p_snapshot_id;
  -- Soft delete; the name is freed for a new snapshot.
  UPDATE public.snapshots SET deleted_at = now(), name = left(name, 60) || ' (deleted ' || left(id::text, 8) || ')'
  WHERE id = p_snapshot_id AND deleted_at IS NULL;
END; $$;
--> statement-breakpoint

-- Copy a snapshot into a (new) client account: fresh ids everywhere (references between the copied
-- items follow), pages unpublished, workflows and funnels as drafts. Called only by onboarding.
CREATE FUNCTION app.apply_snapshot_internal(p_snapshot_id uuid, p_sub_account_id uuid, p_actor uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE snap record; v_agency uuid; v_text text; v_old text; v_contents jsonb; t text; v_over jsonb;
BEGIN
  SELECT * INTO snap FROM public.snapshots WHERE id = p_snapshot_id;
  SELECT agency_id INTO v_agency FROM public.sub_accounts WHERE id = p_sub_account_id;
  IF snap.id IS NULL OR v_agency IS DISTINCT FROM snap.agency_id THEN RAISE EXCEPTION 'snapshot not found' USING ERRCODE = 'P0002'; END IF;
  v_text := snap.contents::text;
  FOR v_old IN SELECT DISTINCT e ->> 'id' FROM jsonb_each(snap.contents) j(k, arr), jsonb_array_elements(j.arr) e WHERE e ? 'id' LOOP
    v_text := replace(v_text, v_old, gen_random_uuid()::text);
  END LOOP;
  IF snap.source_sub_account_id IS NOT NULL THEN v_text := replace(v_text, snap.source_sub_account_id::text, p_sub_account_id::text); END IF;
  v_contents := v_text::jsonb;
  FOREACH t IN ARRAY ARRAY['custom_field_definitions', 'custom_values', 'pipelines', 'pipeline_stages', 'forms', 'pages', 'workflows', 'funnels', 'funnel_steps'] LOOP
    CONTINUE WHEN NOT v_contents ? t;
    v_over := jsonb_build_object('agency_id', v_agency, 'sub_account_id', p_sub_account_id, 'created_at', now(), 'updated_at', now(), 'created_by', p_actor)
      || CASE t WHEN 'pages' THEN jsonb_build_object('published_content', NULL, 'published_at', NULL)
                WHEN 'workflows' THEN jsonb_build_object('status', 'draft', 'date_checked_on', NULL)
                WHEN 'funnels' THEN jsonb_build_object('status', 'draft', 'published_at', NULL)
                ELSE '{}'::jsonb END;
    EXECUTE format('INSERT INTO public.%1$I SELECT (jsonb_populate_record(NULL::public.%1$I, e || $2)).* FROM jsonb_array_elements($1) e', t)
      USING v_contents -> t, v_over;
  END LOOP;
END; $$;
--> statement-breakpoint

-- ── Onboarding ─────────────────────────────────────────────────────────────────────────
-- Creates the client account, loads the snapshot (given, or the plan's), adds a starter pipeline
-- if the snapshot had none, and invites the owner (Account owner role). Idempotent on
-- (agency, source, source_ref). Checkout never raises: a duplicate owner or a full plan is recorded
-- and flagged on the agency dashboard instead.
CREATE FUNCTION app.onboard_client_internal(p_agency_id uuid, p_name text, p_timezone text, p_kind text, p_plan_id uuid, p_snapshot_id uuid,
  p_owner_email text, p_owner_name text, p_source text, p_source_ref text, p_token_hash text, p_actor uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE prev record; v_email text := nullif(lower(trim(coalesce(p_owner_email, ''))), ''); v_snap uuid; v_sub uuid; v_pipeline uuid; v_inv uuid; v_onb uuid; v_limit int;
  v_checkout boolean := p_source = 'checkout';
BEGIN
  SELECT * INTO prev FROM public.client_onboardings WHERE agency_id = p_agency_id AND source = p_source AND source_ref = p_source_ref;
  IF FOUND THEN RETURN jsonb_build_object('status', prev.status, 'onboarding_id', prev.id, 'sub_account_id', prev.sub_account_id, 'invitation_id', prev.invitation_id, 'existing', true); END IF;
  IF p_kind NOT IN ('client', 'internal') OR length(trim(coalesce(p_name, ''))) < 2 OR length(p_name) > 100 THEN RAISE EXCEPTION 'invalid' USING ERRCODE = '22023'; END IF;
  IF p_plan_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.plans WHERE id = p_plan_id AND agency_id = p_agency_id AND level = 'sub_account') THEN
    RAISE EXCEPTION 'pick one of your client plans' USING ERRCODE = '22023';
  END IF;
  v_snap := coalesce(p_snapshot_id, (SELECT snapshot_id FROM public.plans WHERE id = p_plan_id));
  IF v_snap IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.snapshots WHERE id = v_snap AND agency_id = p_agency_id AND deleted_at IS NULL) THEN RAISE EXCEPTION 'pick one of your snapshots' USING ERRCODE = '22023'; END IF;
  IF v_email IS NOT NULL AND v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' THEN RAISE EXCEPTION 'enter a valid owner email' USING ERRCODE = '22023'; END IF;

  -- After checkout, someone already in the agency (or already onboarded) never gets a second account.
  IF v_checkout AND v_email IS NOT NULL AND (
       EXISTS (SELECT 1 FROM auth.users u JOIN public.memberships m ON m.user_id = u.id WHERE lower(u.email) = v_email AND m.agency_id = p_agency_id)
    OR EXISTS (SELECT 1 FROM public.client_onboardings o WHERE o.agency_id = p_agency_id AND lower(o.owner_email) = v_email AND o.status = 'created')) THEN
    INSERT INTO public.client_onboardings (agency_id, source, source_ref, owner_email, owner_name, plan_id, snapshot_id, status, note, created_by)
    VALUES (p_agency_id, p_source, p_source_ref, v_email, p_owner_name, p_plan_id, v_snap, 'duplicate', 'This email already has an account in your agency, so no new account was created.', p_actor)
    RETURNING id INTO v_onb;
    RETURN jsonb_build_object('status', 'duplicate', 'onboarding_id', v_onb);
  END IF;

  v_limit := app.agency_sub_account_limit(p_agency_id);
  IF v_limit IS NOT NULL AND (SELECT count(*) FROM public.sub_accounts WHERE agency_id = p_agency_id) >= v_limit THEN
    IF NOT v_checkout THEN RAISE EXCEPTION 'your agency plan allows % client accounts', v_limit USING ERRCODE = '22023'; END IF;
    INSERT INTO public.client_onboardings (agency_id, source, source_ref, owner_email, owner_name, plan_id, snapshot_id, status, note, created_by)
    VALUES (p_agency_id, p_source, p_source_ref, v_email, p_owner_name, p_plan_id, v_snap, 'failed', format('Your agency plan allows %s client accounts. Upgrade, then create this account by hand.', v_limit), p_actor)
    RETURNING id INTO v_onb;
    RETURN jsonb_build_object('status', 'failed', 'onboarding_id', v_onb);
  END IF;

  INSERT INTO public.sub_accounts (agency_id, name, timezone, kind, plan_id)
  VALUES (p_agency_id, trim(p_name), coalesce(nullif(trim(coalesce(p_timezone, '')), ''), 'Asia/Kolkata'), p_kind, p_plan_id)
  RETURNING id INTO v_sub;
  IF v_snap IS NOT NULL THEN PERFORM app.apply_snapshot_internal(v_snap, v_sub, p_actor); END IF;
  IF NOT EXISTS (SELECT 1 FROM public.pipelines WHERE sub_account_id = v_sub) THEN
    INSERT INTO public.pipelines (agency_id, sub_account_id, name) VALUES (p_agency_id, v_sub, 'Sales pipeline') RETURNING id INTO v_pipeline;
    INSERT INTO public.pipeline_stages (agency_id, sub_account_id, pipeline_id, name, position)
    SELECT p_agency_id, v_sub, v_pipeline, s.name, s.pos - 1
    FROM unnest(ARRAY['New lead', 'Contacted', 'Qualified', 'Proposal sent', 'Negotiation']) WITH ORDINALITY s(name, pos);
  END IF;
  IF v_email IS NOT NULL AND p_token_hash IS NOT NULL THEN
    INSERT INTO public.invitations (agency_id, sub_account_id, email, sub_account_role, membership_role, token_hash, invited_by, expires_at)
    VALUES (p_agency_id, v_sub, v_email, 'admin', 'sub_owner', p_token_hash, p_actor, now() + interval '7 days')
    RETURNING id INTO v_inv;
  END IF;
  INSERT INTO public.client_onboardings (agency_id, sub_account_id, source, source_ref, owner_email, owner_name, plan_id, snapshot_id, status, invitation_id, created_by)
  VALUES (p_agency_id, v_sub, p_source, p_source_ref, v_email, nullif(trim(coalesce(p_owner_name, '')), ''), p_plan_id, v_snap, 'created', v_inv, p_actor)
  RETURNING id INTO v_onb;
  RETURN jsonb_build_object('status', 'created', 'onboarding_id', v_onb, 'sub_account_id', v_sub, 'invitation_id', v_inv);
END; $$;
--> statement-breakpoint

-- Agency staff: create a client (or internal) account, optionally from a snapshot, on a plan, and
-- invite its owner. p_token_hash: sha256 of the invitation link token (made by the app).
CREATE FUNCTION app.onboard_client(p_agency_id uuid, p_name text, p_timezone text, p_kind text, p_plan_id uuid, p_snapshot_id uuid,
  p_owner_email text, p_owner_name text, p_token_hash text) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT (app.is_platform_owner() OR app.can_agency(p_agency_id, 'sub_accounts.create')) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  RETURN app.onboard_client_internal(p_agency_id, p_name, p_timezone, p_kind, p_plan_id, p_snapshot_id, p_owner_email, p_owner_name,
    CASE WHEN p_snapshot_id IS NULL THEN 'manual' ELSE 'snapshot' END, gen_random_uuid()::text, p_token_hash, auth.uid());
END; $$;
--> statement-breakpoint

-- The snapshot a client plan loads (checkout and onboarding).
CREATE FUNCTION app.set_plan_snapshot(p_plan_id uuid, p_snapshot_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE p record;
BEGIN
  SELECT * INTO p FROM public.plans WHERE id = p_plan_id AND level = 'sub_account';
  IF NOT FOUND OR NOT (app.is_platform_owner() OR app.can_agency(p.agency_id, 'saas_plans.manage')) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF p_snapshot_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.snapshots WHERE id = p_snapshot_id AND agency_id = p.agency_id AND deleted_at IS NULL) THEN RAISE EXCEPTION 'pick one of your snapshots' USING ERRCODE = '22023'; END IF;
  UPDATE public.plans SET snapshot_id = p_snapshot_id WHERE id = p_plan_id;
END; $$;
--> statement-breakpoint

-- ── After a paid checkout ───────────────────────────────────────────────────────────────
-- Only the agency's own (internal) account sells client plans, and only people who manage client
-- plans can tag a product with one.
CREATE FUNCTION app.check_product_saas_plan() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.saas_plan_id IS NULL OR (TG_OP = 'UPDATE' AND NEW.saas_plan_id IS NOT DISTINCT FROM OLD.saas_plan_id) THEN RETURN NEW; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.plans WHERE id = NEW.saas_plan_id AND agency_id = NEW.agency_id AND level = 'sub_account') THEN
    RAISE EXCEPTION 'pick one of your client plans' USING ERRCODE = '22023';
  END IF;
  IF (SELECT kind FROM public.sub_accounts WHERE id = NEW.sub_account_id) <> 'internal' THEN
    RAISE EXCEPTION 'only the agency''s own account can sell client plans' USING ERRCODE = '22023';
  END IF;
  IF auth.uid() IS NOT NULL AND NOT (app.is_platform_owner() OR app.can_agency(NEW.agency_id, 'saas_plans.manage')) THEN
    RAISE EXCEPTION 'only people who manage client plans can sell them' USING ERRCODE = '22023';
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE TRIGGER check_saas_plan BEFORE INSERT OR UPDATE OF saas_plan_id ON public.products FOR EACH ROW EXECUTE FUNCTION app.check_product_saas_plan();
--> statement-breakpoint

-- When an order for a client-plan product becomes paid on a live (not test-mode) account, create
-- the client account. Never fails the payment: problems are recorded for the agency instead.
CREATE FUNCTION app.on_order_paid_onboard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_plan uuid; v_live boolean; v_name text;
BEGIN
  IF NEW.status <> 'paid' OR OLD.status = 'paid' OR NEW.product_id IS NULL THEN RETURN NULL; END IF;
  SELECT saas_plan_id INTO v_plan FROM public.products WHERE id = NEW.product_id;
  IF v_plan IS NULL THEN RETURN NULL; END IF;
  SELECT coalesce(bool_or(test_mode = 0), false) INTO v_live FROM public.payment_accounts WHERE sub_account_id = NEW.sub_account_id AND provider = NEW.provider;
  IF NOT v_live THEN RETURN NULL; END IF;
  v_name := coalesce(nullif(trim(NEW.customer ->> 'name'), ''), nullif(split_part(NEW.customer ->> 'email', '@', 1), ''), 'New client');
  IF length(v_name) < 2 THEN v_name := v_name || ' account'; END IF;
  BEGIN
    PERFORM app.onboard_client_internal(NEW.agency_id, left(v_name, 100), NULL, 'client', v_plan, NULL, NEW.customer ->> 'email', NEW.customer ->> 'name',
      'checkout', NEW.id::text, NULL, NULL);
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO public.client_onboardings (agency_id, source, source_ref, owner_email, owner_name, plan_id, status, note)
    VALUES (NEW.agency_id, 'checkout', NEW.id::text, lower(NEW.customer ->> 'email'), NEW.customer ->> 'name', v_plan, 'failed', left('Couldn''t create the account: ' || SQLERRM, 500))
    ON CONFLICT ON CONSTRAINT client_onboardings_source_key DO NOTHING;
  END;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER onboard_on_order_paid AFTER UPDATE OF status ON public.orders FOR EACH ROW EXECUTE FUNCTION app.on_order_paid_onboard();
--> statement-breakpoint

-- The server then issues the owner's invitation once (it emails the link) — trusted step.
CREATE FUNCTION app.onboarding_issue_invite(p_order_id uuid, p_token_hash text)
RETURNS TABLE (email text, owner_name text, account_name text, agency_name text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE o record; v_inv uuid;
BEGIN
  SELECT * INTO o FROM public.client_onboardings c
  WHERE c.source = 'checkout' AND c.source_ref = p_order_id::text AND c.status = 'created' AND c.invitation_id IS NULL
    AND c.sub_account_id IS NOT NULL AND c.owner_email IS NOT NULL
  FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  INSERT INTO public.invitations (agency_id, sub_account_id, email, sub_account_role, membership_role, token_hash, expires_at)
  VALUES (o.agency_id, o.sub_account_id, o.owner_email, 'admin', 'sub_owner', p_token_hash, now() + interval '7 days')
  RETURNING id INTO v_inv;
  UPDATE public.client_onboardings SET invitation_id = v_inv WHERE id = o.id;
  RETURN QUERY SELECT o.owner_email, o.owner_name, s.name, a.name FROM public.sub_accounts s JOIN public.agencies a ON a.id = s.agency_id WHERE s.id = o.sub_account_id;
END; $$;
--> statement-breakpoint

-- Dismiss a duplicate or failed onboarding on the dashboard.
CREATE FUNCTION app.resolve_onboarding(p_onboarding_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_agency uuid;
BEGIN
  SELECT agency_id INTO v_agency FROM public.client_onboardings WHERE id = p_onboarding_id;
  IF v_agency IS NULL OR NOT (app.is_platform_owner() OR app.can_agency(v_agency, 'sub_accounts.create')) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  UPDATE public.client_onboardings SET resolved_at = now() WHERE id = p_onboarding_id;
END; $$;
--> statement-breakpoint

-- ── "Request upgrade" on a locked feature ──────────────────────────────────────────────
CREATE FUNCTION app.request_upgrade(p_sub_account_id uuid, p_feature text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_agency uuid; v_id uuid;
BEGIN
  SELECT agency_id INTO v_agency FROM public.sub_accounts WHERE id = p_sub_account_id;
  IF v_agency IS NULL OR NOT app.can_access_sub_account(p_sub_account_id) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF coalesce(app.feature_state(p_sub_account_id, p_feature), '') <> 'locked' THEN RAISE EXCEPTION 'that feature isn''t locked' USING ERRCODE = '22023'; END IF;
  SELECT id INTO v_id FROM public.upgrade_requests WHERE sub_account_id = p_sub_account_id AND feature_key = p_feature AND resolved_at IS NULL;
  IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  INSERT INTO public.upgrade_requests (agency_id, sub_account_id, feature_key, requested_by) VALUES (v_agency, p_sub_account_id, p_feature, auth.uid()) RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint

CREATE FUNCTION app.resolve_upgrade_request(p_request_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_agency uuid;
BEGIN
  SELECT agency_id INTO v_agency FROM public.upgrade_requests WHERE id = p_request_id;
  IF v_agency IS NULL OR NOT (app.is_platform_owner() OR app.can_agency(v_agency, 'saas_plans.manage')) THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  UPDATE public.upgrade_requests SET resolved_at = now() WHERE id = p_request_id;
END; $$;
--> statement-breakpoint

-- ── Accepting an invitation can give a system role (the new client's Account owner) ──────
CREATE OR REPLACE FUNCTION app.accept_invitation(p_token text) RETURNS jsonb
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
    IF inv.membership_role IS NOT NULL THEN
      UPDATE public.memberships SET role_id = app.system_role_id(inv.membership_role)
      WHERE user_id = v_user AND sub_account_id = inv.sub_account_id;
    END IF;
  END IF;

  UPDATE public.invitations SET accepted_at = now(), accepted_by = v_user WHERE id = inv.id;
  RETURN jsonb_build_object('agency_id', inv.agency_id, 'sub_account_id', inv.sub_account_id);
END;
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.agency_sub_account_limit(uuid), app.snapshot_tables(text[]), app.capture_snapshot(uuid, text, text, uuid, text[]), app.delete_snapshot(uuid),
  app.apply_snapshot_internal(uuid, uuid, uuid), app.onboard_client_internal(uuid, text, text, text, uuid, uuid, text, text, text, text, text, uuid),
  app.onboard_client(uuid, text, text, text, uuid, uuid, text, text, text), app.set_plan_snapshot(uuid, uuid), app.check_product_saas_plan(), app.on_order_paid_onboard(),
  app.onboarding_issue_invite(uuid, text), app.resolve_onboarding(uuid), app.request_upgrade(uuid, text), app.resolve_upgrade_request(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.capture_snapshot(uuid, text, text, uuid, text[]), app.delete_snapshot(uuid), app.onboard_client(uuid, text, text, text, uuid, uuid, text, text, text),
  app.set_plan_snapshot(uuid, uuid), app.resolve_onboarding(uuid), app.request_upgrade(uuid, text), app.resolve_upgrade_request(uuid) TO authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.onboarding_issue_invite(uuid, text) TO app_service;
