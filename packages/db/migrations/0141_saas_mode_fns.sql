-- SaaS mode (docs/HIERARCHY.md "SaaS mode"): an agency sells client accounts on a subscription (or
-- instalments) from its own workspace. The first payment (or the start of a free trial) creates the
-- account; a failed payment pauses it after the agency's grace period, a cancelled subscription
-- pauses it straight away, and a payment brings it back. Paused accounts are closed to the client's
-- own people (app.can); agency staff keep access so they can sort it out.

ALTER TABLE public.sub_accounts ADD CONSTRAINT sub_accounts_billing_subscription_fk
  FOREIGN KEY (billing_subscription_id) REFERENCES public.subscriptions(id) ON DELETE SET NULL;
--> statement-breakpoint

-- Signed-in people may rename an account and change its time zone; its kind, plan, status and
-- billing state change only through the checked functions.
REVOKE UPDATE ON public.sub_accounts FROM anon, authenticated;
--> statement-breakpoint
GRANT UPDATE (name, timezone, updated_at) ON public.sub_accounts TO authenticated;
--> statement-breakpoint


-- A paused account is closed to memberships of that account; agency-wide memberships still pass.
CREATE OR REPLACE FUNCTION app.can(p_sub_account_id uuid, p_key text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH perm AS (SELECT p.key, p.module, p.level, p.superadmin_only FROM public.permissions p WHERE p.key = p_key AND p.level IN ('sub_account', 'agency')),
  sa AS (SELECT s.agency_id, coalesce(s.billing_paused_at <= now(), false) AS paused
         FROM public.sub_accounts s WHERE s.id = p_sub_account_id AND s.status = 'active'),
  ms AS (SELECT m.id FROM public.memberships m JOIN sa ON sa.agency_id = m.agency_id
         WHERE m.user_id = auth.uid() AND m.status = 'active'
           AND (m.sub_account_id IS NULL OR (m.sub_account_id = p_sub_account_id AND NOT sa.paused)))
  SELECT EXISTS (
    SELECT 1 FROM perm, sa
    WHERE (NOT perm.superadmin_only OR EXISTS (SELECT 1 FROM public.agency_superadmin_keys k WHERE k.agency_id = sa.agency_id AND k.permission_key = perm.key))
      AND (perm.level = 'agency' OR app.key_features_enabled(p_sub_account_id, perm.key, perm.module))
      AND EXISTS (SELECT 1 FROM ms WHERE app.membership_grants(ms.id, perm.key))
      AND (perm.level = 'agency' OR perm.key = perm.module || '.view' OR EXISTS (SELECT 1 FROM ms WHERE app.membership_grants(ms.id, perm.module || '.view'))));
$$;
--> statement-breakpoint


-- Subscriptions and instalments may now sell a client plan too (the subscription onboards once).
CREATE OR REPLACE FUNCTION app.check_product_billing() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.billing <> 'one_time' THEN
    IF NEW.bump_product_id IS NOT NULL THEN
      RAISE EXCEPTION 'subscriptions and instalments can''t have an order bump' USING ERRCODE = '22023';
    END IF;
    IF TG_OP = 'UPDATE' AND EXISTS (SELECT 1 FROM public.products p WHERE p.bump_product_id = NEW.id AND p.id <> NEW.id) THEN
      RAISE EXCEPTION 'this product is another product''s order bump, so it must stay a one-time price' USING ERRCODE = '22023';
    END IF;
  END IF;
  IF NEW.bump_product_id IS NOT NULL
    AND EXISTS (SELECT 1 FROM public.products b WHERE b.id = NEW.bump_product_id AND b.billing <> 'one_time') THEN
    RAISE EXCEPTION 'the order bump must be a one-time price' USING ERRCODE = '22023';
  END IF;
  -- A new price or interval needs a new Razorpay plan.
  IF TG_OP = 'UPDATE' AND (NEW.amount, NEW.currency, NEW.billing_interval, NEW.billing_interval_count)
    IS DISTINCT FROM (OLD.amount, OLD.currency, OLD.billing_interval, OLD.billing_interval_count) THEN
    NEW.razorpay_plan_id := NULL;
    NEW.razorpay_plan_key := NULL;
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint


-- Orders that belong to a subscription never create accounts: the subscription does (below), once.
CREATE OR REPLACE FUNCTION app.on_order_paid_onboard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_plan uuid; v_live boolean; v_name text;
BEGIN
  IF NEW.status <> 'paid' OR OLD.status = 'paid' OR NEW.product_id IS NULL OR NEW.subscription_id IS NOT NULL THEN RETURN NULL; END IF;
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


-- When a payment fails, the account keeps working for the agency's grace period.
CREATE FUNCTION app.client_pause_at(p_agency_id uuid) RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT now() + make_interval(days => coalesce((SELECT a.client_grace_days FROM public.agencies a WHERE a.id = p_agency_id), 7));
$$;
--> statement-breakpoint


-- Creates the client account for a subscription that sells a client plan (once), or brings back
-- the buyer's own paused account when they subscribe again. Never fails the payment.
CREATE FUNCTION app.saas_onboard_subscription(p_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s record; v_plan uuid; v_live boolean; v_name text; v_email text; v_r jsonb; v_old record; v_ref text := 'subscription:' || p_id::text;
BEGIN
  SELECT * INTO s FROM public.subscriptions WHERE id = p_id;
  IF NOT FOUND OR s.product_id IS NULL THEN RETURN; END IF;
  SELECT saas_plan_id INTO v_plan FROM public.products WHERE id = s.product_id;
  IF v_plan IS NULL THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM public.client_onboardings WHERE agency_id = s.agency_id AND source = 'checkout' AND source_ref = v_ref) THEN RETURN; END IF;
  SELECT coalesce(bool_or(test_mode = 0), false) INTO v_live FROM public.payment_accounts WHERE sub_account_id = s.sub_account_id AND provider = s.provider;
  IF NOT v_live THEN RETURN; END IF;
  v_email := nullif(lower(trim(coalesce(s.customer ->> 'email', ''))), '');

  -- Subscribing again: the account this buyer already owns, paused when the old subscription ended.
  SELECT sa.id, o.invitation_id INTO v_old
  FROM public.client_onboardings o JOIN public.sub_accounts sa ON sa.id = o.sub_account_id
  WHERE o.agency_id = s.agency_id AND o.status = 'created' AND v_email IS NOT NULL AND lower(o.owner_email) = v_email
    AND sa.billing_pause_reason IN ('cancelled', 'payment_failed')
    AND (sa.billing_subscription_id IS NULL OR NOT EXISTS (
      SELECT 1 FROM public.subscriptions x WHERE x.id = sa.billing_subscription_id AND x.status IN ('active', 'past_due')))
  ORDER BY o.created_at DESC LIMIT 1;
  IF v_old.id IS NOT NULL THEN
    UPDATE public.sub_accounts SET billing_subscription_id = s.id, plan_id = v_plan, billing_paused_at = NULL, billing_pause_reason = NULL WHERE id = v_old.id;
    INSERT INTO public.client_onboardings (agency_id, sub_account_id, source, source_ref, owner_email, owner_name, plan_id, status, invitation_id, note)
    VALUES (s.agency_id, v_old.id, 'checkout', v_ref, v_email, s.customer ->> 'name', v_plan, 'created', v_old.invitation_id, 'Subscribed again: their paused account is back on.')
    ON CONFLICT ON CONSTRAINT client_onboardings_source_key DO NOTHING;
    RETURN;
  END IF;

  v_name := coalesce(nullif(trim(s.customer ->> 'name'), ''), nullif(split_part(v_email, '@', 1), ''), 'New client');
  IF length(v_name) < 2 THEN v_name := v_name || ' account'; END IF;
  BEGIN
    v_r := app.onboard_client_internal(s.agency_id, left(v_name, 100), NULL, 'client', v_plan, NULL, v_email, s.customer ->> 'name',
      'checkout', v_ref, NULL, NULL);
    IF v_r ->> 'sub_account_id' IS NOT NULL THEN
      UPDATE public.sub_accounts SET billing_subscription_id = s.id WHERE id = (v_r ->> 'sub_account_id')::uuid;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    INSERT INTO public.client_onboardings (agency_id, source, source_ref, owner_email, owner_name, plan_id, status, note)
    VALUES (s.agency_id, 'checkout', v_ref, v_email, s.customer ->> 'name', v_plan, 'failed', left('Couldn''t create the account: ' || SQLERRM, 500))
    ON CONFLICT ON CONSTRAINT client_onboardings_source_key DO NOTHING;
  END;
END; $$;
--> statement-breakpoint


-- Keeps the paid-for client account in step with its subscription.
CREATE FUNCTION app.saas_subscription_sync() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_plan uuid;
BEGIN
  -- Live (first charge, or a free trial started): create the account.
  IF NEW.status IN ('active', 'completed') AND OLD.status = 'pending' THEN
    PERFORM app.saas_onboard_subscription(NEW.id);
  END IF;

  -- A plan change to another product that sells a client plan moves the account to that plan.
  IF NEW.product_id IS DISTINCT FROM OLD.product_id THEN
    SELECT saas_plan_id INTO v_plan FROM public.products WHERE id = NEW.product_id;
    IF v_plan IS NOT NULL THEN
      UPDATE public.sub_accounts SET plan_id = v_plan WHERE billing_subscription_id = NEW.id AND plan_id IS DISTINCT FROM v_plan;
    END IF;
  END IF;

  IF NEW.status = 'past_due' AND OLD.status <> 'past_due' THEN
    UPDATE public.sub_accounts SET billing_paused_at = least(coalesce(billing_paused_at, 'infinity'), app.client_pause_at(agency_id)),
      billing_pause_reason = coalesce(billing_pause_reason, 'payment_failed')
    WHERE billing_subscription_id = NEW.id AND billing_pause_reason IS DISTINCT FROM 'manual';
  ELSIF NEW.status = 'cancelled' AND OLD.status <> 'cancelled' THEN
    UPDATE public.sub_accounts SET billing_paused_at = now(), billing_pause_reason = 'cancelled'
    WHERE billing_subscription_id = NEW.id AND billing_pause_reason IS DISTINCT FROM 'manual';
  ELSIF NEW.status IN ('active', 'completed') AND (OLD.status = 'past_due' OR NEW.paid_count > OLD.paid_count) THEN
    -- Paid again (or the instalments are all paid): back on.
    UPDATE public.sub_accounts SET billing_paused_at = NULL, billing_pause_reason = NULL
    WHERE billing_subscription_id = NEW.id AND billing_pause_reason = 'payment_failed';
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
CREATE TRIGGER saas_subscription_sync AFTER UPDATE OF status, paid_count, product_id ON public.subscriptions
  FOR EACH ROW EXECUTE FUNCTION app.saas_subscription_sync();
--> statement-breakpoint


-- Server, after a subscription went live: issue the new account owner's invitation once (it emails the link).
CREATE FUNCTION app.subscription_onboarding_invite(p_subscription_id uuid, p_token_hash text)
RETURNS TABLE (email text, owner_name text, account_name text, agency_name text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE o record; v_inv uuid;
BEGIN
  SELECT * INTO o FROM public.client_onboardings c
  WHERE c.source = 'checkout' AND c.source_ref = 'subscription:' || p_subscription_id::text AND c.status = 'created' AND c.invitation_id IS NULL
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


-- Agency (Client plans permission): pause a client account by hand, or bring it back.
CREATE FUNCTION app.set_client_paused(p_sub_account_id uuid, p_paused boolean) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s record;
BEGIN
  SELECT * INTO s FROM public.sub_accounts WHERE id = p_sub_account_id FOR UPDATE;
  IF NOT FOUND OR NOT (app.is_platform_owner() OR app.can_agency(s.agency_id, 'saas_plans.manage')) THEN
    RAISE EXCEPTION 'you don''t have permission to pause client accounts' USING ERRCODE = '42501';
  END IF;
  IF s.kind <> 'client' THEN RAISE EXCEPTION 'only client accounts can be paused' USING ERRCODE = '22023'; END IF;
  IF p_paused THEN
    UPDATE public.sub_accounts SET billing_paused_at = now(), billing_pause_reason = 'manual' WHERE id = s.id;
  ELSE
    UPDATE public.sub_accounts SET billing_paused_at = NULL, billing_pause_reason = NULL WHERE id = s.id;
  END IF;
END; $$;
--> statement-breakpoint

-- Agency (Client plans permission): the grace period after a failed payment.
CREATE FUNCTION app.set_client_grace_days(p_agency_id uuid, p_days int) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT (app.is_platform_owner() OR app.can_agency(p_agency_id, 'saas_plans.manage')) THEN
    RAISE EXCEPTION 'you don''t have permission to change client billing' USING ERRCODE = '42501';
  END IF;
  IF p_days IS NULL OR p_days < 0 OR p_days > 60 THEN RAISE EXCEPTION 'pick 0 to 60 days' USING ERRCODE = '22023'; END IF;
  UPDATE public.agencies SET client_grace_days = p_days WHERE id = p_agency_id;
END; $$;
--> statement-breakpoint


REVOKE ALL ON FUNCTION app.client_pause_at(uuid), app.saas_onboard_subscription(uuid), app.saas_subscription_sync(),
  app.subscription_onboarding_invite(uuid, text), app.set_client_paused(uuid, boolean), app.set_client_grace_days(uuid, int) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.set_client_paused(uuid, boolean), app.set_client_grace_days(uuid, int) TO authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.subscription_onboarding_invite(uuid, text) TO app_service;
