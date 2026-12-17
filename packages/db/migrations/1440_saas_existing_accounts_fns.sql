-- Paying for an existing client account (docs/HIERARCHY.md "Paying for an existing account"). A product that sells a
-- client plan normally creates a new client account when it's paid. A signed link (/pay/<product>?for=<token>, made by
-- the server for the agency or for the account's own owner) instead ties the checkout to one existing client account of
-- the same agency: the order or subscription keeps it in target_sub_account_id, and when it's paid (live mode only, as
-- before) that account moves to the plan, no account is created and no owner invitation is sent. The subscription then
-- keeps the account in step exactly like an account it created (app.saas_subscription_sync works on
-- billing_subscription_id).


-- Why a client plan can't be paid for this account now (null: it can). Only the agency's own, live client accounts;
-- never one with a live plan subscription (active or past due) other than p_subscription, so nothing is billed twice.
CREATE FUNCTION app.saas_target_problem(p_agency_id uuid, p_target uuid, p_subscription uuid DEFAULT NULL) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE
    WHEN s.id IS NULL OR s.agency_id IS DISTINCT FROM p_agency_id OR s.kind <> 'client' OR s.deleted_at IS NOT NULL OR s.status <> 'active'
      THEN 'this payment link isn''t valid for any of the agency''s client accounts'
    WHEN EXISTS (SELECT 1 FROM public.subscriptions x WHERE x.id = s.billing_subscription_id AND x.id IS DISTINCT FROM p_subscription
                   AND x.status IN ('active', 'past_due'))
      THEN 'this account already has a plan subscription. Change or cancel that one instead of starting a second'
  END
  FROM (SELECT 1) one LEFT JOIN public.sub_accounts s ON s.id = p_target;
$$;
--> statement-breakpoint


-- Server (withService), on the checkout page and before the payment starts: the account a signed ?for= link is for.
-- Null when the product doesn't sell a client plan. For an account that can't take it, only the reason (no name).
CREATE FUNCTION app.saas_checkout_target(p_product_id uuid, p_target uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE p record; s record; v_problem text; v_owner record;
BEGIN
  SELECT pr.id, pr.agency_id, pr.saas_plan_id, pl.name AS plan_name INTO p
  FROM public.products pr LEFT JOIN public.plans pl ON pl.id = pr.saas_plan_id WHERE pr.id = p_product_id;
  IF NOT FOUND OR p.saas_plan_id IS NULL THEN RETURN NULL; END IF;
  v_problem := app.saas_target_problem(p.agency_id, p_target);
  SELECT sa.id, sa.name, cp.name AS current_plan_name INTO s
  FROM public.sub_accounts sa LEFT JOIN public.plans cp ON cp.id = sa.plan_id
  WHERE sa.id = p_target AND sa.agency_id = p.agency_id AND sa.kind = 'client' AND sa.deleted_at IS NULL;
  IF s.id IS NULL THEN RETURN jsonb_build_object('problem', v_problem); END IF;
  -- The account's owner (its highest role), else the person its last checkout or onboarding named.
  SELECT pf.full_name AS name, lower(pf.email) AS email INTO v_owner
  FROM public.memberships m JOIN public.roles r ON r.id = m.role_id JOIN public.profiles pf ON pf.id = m.user_id
  WHERE m.sub_account_id = s.id AND m.status = 'active' AND pf.email IS NOT NULL
  ORDER BY r.rank DESC, m.created_at LIMIT 1;
  IF v_owner.email IS NULL THEN
    SELECT o.owner_name AS name, o.owner_email AS email INTO v_owner FROM public.client_onboardings o
    WHERE o.sub_account_id = s.id AND o.owner_email IS NOT NULL ORDER BY o.created_at DESC LIMIT 1;
  END IF;
  RETURN jsonb_build_object('sub_account_id', s.id, 'name', s.name, 'current_plan_name', s.current_plan_name, 'plan_name', p.plan_name,
    'owner_name', v_owner.name, 'owner_email', v_owner.email, 'problem', v_problem);
END; $$;
--> statement-breakpoint


-- Server (withService), right after the pending order or subscription was recorded (same transaction): ties it to the
-- existing account. Checked again here; refused (22023, shown to the buyer) when the account can't take the plan.
CREATE FUNCTION app.set_checkout_target(p_order_id uuid, p_subscription_id uuid, p_target uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_agency uuid; v_product uuid; v_problem text;
BEGIN
  IF (p_order_id IS NULL) = (p_subscription_id IS NULL) OR p_target IS NULL THEN RAISE EXCEPTION 'invalid' USING ERRCODE = '22023'; END IF;
  IF p_order_id IS NOT NULL THEN
    SELECT agency_id, product_id INTO v_agency, v_product FROM public.orders
    WHERE id = p_order_id AND status = 'pending' AND target_sub_account_id IS NULL AND subscription_id IS NULL AND parent_order_id IS NULL FOR UPDATE;
  ELSE
    SELECT agency_id, product_id INTO v_agency, v_product FROM public.subscriptions
    WHERE id = p_subscription_id AND status = 'pending' AND target_sub_account_id IS NULL FOR UPDATE;
  END IF;
  IF v_agency IS NULL THEN RAISE EXCEPTION 'checkout not found' USING ERRCODE = 'P0002'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.products WHERE id = v_product AND agency_id = v_agency AND saas_plan_id IS NOT NULL) THEN
    RAISE EXCEPTION 'this product doesn''t sell a client plan' USING ERRCODE = '22023';
  END IF;
  v_problem := app.saas_target_problem(v_agency, p_target, p_subscription_id);
  IF v_problem IS NOT NULL THEN RAISE EXCEPTION '%', v_problem USING ERRCODE = '22023'; END IF;
  IF p_order_id IS NOT NULL THEN
    UPDATE public.orders SET target_sub_account_id = p_target WHERE id = p_order_id;
  ELSE
    UPDATE public.subscriptions SET target_sub_account_id = p_target WHERE id = p_subscription_id;
  END IF;
END; $$;
--> statement-breakpoint


-- After a paid (live) checkout tied to an existing account: put it on the plan instead of creating an account. Once per
-- order or subscription (client_onboardings' source_ref), so webhook retries do nothing. A pause for a failed payment or
-- an ended subscription is lifted; a pause the agency made by hand stays. When the account can no longer take the plan
-- (deleted, moved, or it got another live plan subscription meanwhile) the agency sees it under Needs attention.
CREATE FUNCTION app.saas_attach_plan(p_agency_id uuid, p_target uuid, p_plan uuid, p_subscription uuid, p_ref text, p_email text, p_name text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s record; v_problem text; v_email text := nullif(lower(trim(coalesce(p_email, ''))), ''); v_name text := nullif(trim(coalesce(p_name, '')), '');
BEGIN
  IF EXISTS (SELECT 1 FROM public.client_onboardings WHERE agency_id = p_agency_id AND source = 'checkout' AND source_ref = p_ref) THEN RETURN; END IF;
  SELECT id, agency_id INTO s FROM public.sub_accounts WHERE id = p_target FOR UPDATE;
  v_problem := app.saas_target_problem(p_agency_id, p_target, p_subscription);
  IF v_problem IS NULL AND NOT EXISTS (SELECT 1 FROM public.plans WHERE id = p_plan AND agency_id = p_agency_id AND level = 'sub_account') THEN
    v_problem := 'the plan isn''t one of your client plans';
  END IF;
  IF v_problem IS NOT NULL THEN
    INSERT INTO public.client_onboardings (agency_id, sub_account_id, source, source_ref, owner_email, owner_name, plan_id, status, note)
    VALUES (p_agency_id, CASE WHEN s.agency_id = p_agency_id THEN s.id END, 'checkout', p_ref, v_email, v_name, p_plan, 'failed',
      left('Paid, but the plan couldn''t be added to the chosen account: ' || v_problem || '. Sort it out by hand (or refund the payment).', 500))
    ON CONFLICT ON CONSTRAINT client_onboardings_source_key DO NOTHING;
    RETURN;
  END IF;
  UPDATE public.sub_accounts SET plan_id = p_plan, billing_subscription_id = p_subscription,
    billing_paused_at = CASE WHEN billing_pause_reason IN ('payment_failed', 'cancelled') THEN NULL ELSE billing_paused_at END,
    billing_pause_reason = CASE WHEN billing_pause_reason IN ('payment_failed', 'cancelled') THEN NULL ELSE billing_pause_reason END
  WHERE id = p_target;
  INSERT INTO public.client_onboardings (agency_id, sub_account_id, source, source_ref, owner_email, owner_name, plan_id, status, note)
  VALUES (p_agency_id, p_target, 'checkout', p_ref, v_email, v_name, p_plan, 'attached',
    CASE WHEN p_subscription IS NULL THEN 'Plan paid for this existing account: no new account was created.'
         ELSE 'Plan subscription started for this existing account: no new account was created.' END)
  ON CONFLICT ON CONSTRAINT client_onboardings_source_key DO NOTHING;
END; $$;
--> statement-breakpoint


-- 0141's on_order_paid_onboard: a one-time order tied to an existing account puts that account on the plan.
CREATE OR REPLACE FUNCTION app.on_order_paid_onboard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_plan uuid; v_live boolean; v_name text;
BEGIN
  IF NEW.status <> 'paid' OR OLD.status = 'paid' OR NEW.product_id IS NULL OR NEW.subscription_id IS NOT NULL THEN RETURN NULL; END IF;
  SELECT saas_plan_id INTO v_plan FROM public.products WHERE id = NEW.product_id;
  IF v_plan IS NULL THEN RETURN NULL; END IF;
  SELECT coalesce(bool_or(test_mode = 0), false) INTO v_live FROM public.payment_accounts WHERE sub_account_id = NEW.sub_account_id AND provider = NEW.provider;
  IF NOT v_live THEN RETURN NULL; END IF;
  IF NEW.target_sub_account_id IS NOT NULL THEN
    BEGIN
      PERFORM app.saas_attach_plan(NEW.agency_id, NEW.target_sub_account_id, v_plan, NULL, NEW.id::text, NEW.customer ->> 'email', NEW.customer ->> 'name');
    EXCEPTION WHEN OTHERS THEN
      INSERT INTO public.client_onboardings (agency_id, source, source_ref, owner_email, owner_name, plan_id, status, note)
      VALUES (NEW.agency_id, 'checkout', NEW.id::text, lower(NEW.customer ->> 'email'), NEW.customer ->> 'name', v_plan, 'failed', left('Couldn''t add the plan to the chosen account: ' || SQLERRM, 500))
      ON CONFLICT ON CONSTRAINT client_onboardings_source_key DO NOTHING;
    END;
    RETURN NULL;
  END IF;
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


-- 0141's saas_onboard_subscription: a subscription tied to an existing account puts that account on the plan and makes
-- it the account's billing subscription (no new account, no invitation).
CREATE OR REPLACE FUNCTION app.saas_onboard_subscription(p_id uuid) RETURNS void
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

  -- Paid for an existing account (the signed ?for= link).
  IF s.target_sub_account_id IS NOT NULL THEN
    BEGIN
      PERFORM app.saas_attach_plan(s.agency_id, s.target_sub_account_id, v_plan, s.id, v_ref, v_email, s.customer ->> 'name');
    EXCEPTION WHEN OTHERS THEN
      INSERT INTO public.client_onboardings (agency_id, source, source_ref, owner_email, owner_name, plan_id, status, note)
      VALUES (s.agency_id, 'checkout', v_ref, v_email, s.customer ->> 'name', v_plan, 'failed', left('Couldn''t add the plan to the chosen account: ' || SQLERRM, 500))
      ON CONFLICT ON CONSTRAINT client_onboardings_source_key DO NOTHING;
    END;
    RETURN;
  END IF;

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


-- Signed in (agency: Client plans permission; client account: Billing permission): the agency's client plan products on
-- sale for this client account, and the account's current plan and plan subscription. The server signs the ?for= links
-- only after this answered for the person. It reads the agency's own workspace's products past RLS, so the account's own
-- owner sees the plans they can pay for (names and prices only).
CREATE FUNCTION app.saas_plan_options(p_sub_account_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s record;
BEGIN
  SELECT sa.id, sa.agency_id, sa.kind, sa.billing_subscription_id, sa.billing_paused_at, sa.billing_pause_reason, pl.name AS plan_name
  INTO s FROM public.sub_accounts sa LEFT JOIN public.plans pl ON pl.id = sa.plan_id
  WHERE sa.id = p_sub_account_id AND sa.deleted_at IS NULL;
  IF NOT FOUND OR NOT (app.is_platform_owner() OR app.can_agency(s.agency_id, 'saas_plans.manage') OR app.can(s.id, 'settings.billing')
    -- Paused for a failed payment or an ended subscription, the account is closed to its own people (app.can); those
    -- who hold Billing here may still see its plans, so they can pay to bring it back.
    OR (s.billing_pause_reason IN ('payment_failed', 'cancelled') AND EXISTS (
      SELECT 1 FROM public.memberships m WHERE m.user_id = auth.uid() AND m.sub_account_id = s.id AND m.status = 'active'
        AND app.membership_grants(m.id, 'settings.billing')))) THEN
    RAISE EXCEPTION 'you don''t have permission to see this account''s billing' USING ERRCODE = '42501';
  END IF;
  IF s.kind <> 'client' THEN RETURN jsonb_build_object('kind', s.kind, 'products', '[]'::jsonb); END IF;
  RETURN jsonb_build_object(
    'kind', s.kind,
    'plan_name', s.plan_name,
    'paused_at', s.billing_paused_at,
    'pause_reason', s.billing_pause_reason,
    'subscription', (SELECT jsonb_build_object('id', x.id, 'status', x.status, 'product_name', x.product_name, 'amount', x.amount, 'currency', x.currency,
        'interval', x.interval, 'interval_count', x.interval_count, 'current_period_end', x.current_period_end)
      FROM public.subscriptions x WHERE x.id = s.billing_subscription_id AND x.status IN ('active', 'past_due')),
    'products', coalesce((SELECT jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'amount', p.amount, 'currency', p.currency, 'billing', p.billing,
        'interval', p.billing_interval, 'interval_count', p.billing_interval_count, 'instalment_count', p.instalment_count, 'plan_name', pl.name)
        ORDER BY p.amount, p.name)
      FROM public.products p JOIN public.sub_accounts w ON w.id = p.sub_account_id AND w.kind = 'internal' AND w.deleted_at IS NULL
      JOIN public.plans pl ON pl.id = p.saas_plan_id
      WHERE p.agency_id = s.agency_id AND p.status = 'active'), '[]'::jsonb));
END; $$;
--> statement-breakpoint


REVOKE ALL ON FUNCTION app.saas_target_problem(uuid, uuid, uuid), app.saas_checkout_target(uuid, uuid), app.set_checkout_target(uuid, uuid, uuid),
  app.saas_attach_plan(uuid, uuid, uuid, uuid, text, text, text), app.saas_plan_options(uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.saas_checkout_target(uuid, uuid), app.set_checkout_target(uuid, uuid, uuid) TO app_service;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.saas_plan_options(uuid) TO authenticated;
