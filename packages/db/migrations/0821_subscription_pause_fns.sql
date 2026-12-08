-- Pausing subscriptions (docs/PAYMENTS.md "Pausing"; GoHighLevel's "Pause subscription"). Someone with payments.manage
-- pauses a buyer's subscription: the provider makes no charges until it's resumed. The status stays active (the buyer
-- keeps the course and community), `paused_at` says it's paused. Requests are sent by the server with the client's keys,
-- like cancellations: request → claim (once) → provider → result. A pause or resume done at the provider (Razorpay
-- dashboard, Stripe "Pause payment collection") arrives by webhook (`app.subscription_paused`).

-- What stops a subscription from being paused (or resumed), or null.
CREATE FUNCTION app.subscription_pause_problem(p_id uuid, p_pause boolean) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE
    WHEN s.id IS NULL THEN 'subscription not found'
    WHEN s.billing <> 'subscription' THEN 'instalment plans can''t be paused'
    WHEN s.status <> 'active' OR s.provider_subscription_id IS NULL THEN
      CASE WHEN p_pause THEN 'only an active subscription can be paused' ELSE 'only an active subscription can be resumed' END
    WHEN p_pause AND s.paused_at IS NOT NULL THEN 'this subscription is already paused'
    WHEN NOT p_pause AND s.paused_at IS NULL THEN 'this subscription isn''t paused'
    WHEN p_pause AND s.paid_count = 0 AND s.trial_ends_at IS NOT NULL THEN 'a subscription can be paused after its free trial'
    WHEN p_pause AND (s.cancel_at_period_end OR s.cancel_requested_at IS NOT NULL) THEN 'this subscription is being cancelled'
    WHEN p_pause AND s.change_requested_at IS NOT NULL THEN 'a plan change is on its way: pause after it'
    WHEN s.pause_requested_at IS NOT NULL AND s.pause_sent_at IS NULL AND s.pause_requested_at > now() - interval '5 minutes'
      THEN 'a pause or resume is already on its way'
    END
  FROM (SELECT 1) one LEFT JOIN public.subscriptions s ON s.id = p_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.subscription_pause_problem(uuid, boolean) FROM public, anon, authenticated;
--> statement-breakpoint

-- Someone with payments.manage asks to pause or resume. The server sends it next.
CREATE FUNCTION app.request_subscription_pause(p_id uuid, p_pause boolean) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s record; v_problem text;
BEGIN
  SELECT * INTO s FROM public.subscriptions WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR NOT app.can(s.sub_account_id, 'payments.manage') THEN
    RAISE EXCEPTION 'you don''t have permission to pause subscriptions' USING ERRCODE = '42501';
  END IF;
  v_problem := app.subscription_pause_problem(p_id, p_pause);
  IF v_problem IS NOT NULL THEN RAISE EXCEPTION '%', v_problem USING ERRCODE = '22023'; END IF;
  UPDATE public.subscriptions SET pause_action = CASE WHEN p_pause THEN 'pause' ELSE 'resume' END, pause_requested_at = now(),
    pause_requested_by = auth.uid(), pause_sent_at = NULL, last_error = NULL
  WHERE id = s.id;
  RETURN 'requested';
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.request_subscription_pause(uuid, boolean) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.request_subscription_pause(uuid, boolean) TO authenticated;
--> statement-breakpoint

-- Server: take a pause or resume (once) and get what's needed to send it.
CREATE FUNCTION app.subscription_pause_claim(p_id uuid)
RETURNS TABLE (id uuid, provider text, provider_subscription_id text, action text, public_key text, encrypted_secret text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s record;
BEGIN
  UPDATE public.subscriptions x SET pause_sent_at = now()
  WHERE x.id = p_id AND x.pause_requested_at IS NOT NULL AND x.pause_sent_at IS NULL AND x.pause_action IN ('pause', 'resume')
    AND x.provider_subscription_id IS NOT NULL AND x.status = 'active'
  RETURNING x.* INTO s;
  IF NOT FOUND THEN RETURN; END IF;
  RETURN QUERY SELECT s.id, s.provider, s.provider_subscription_id, s.pause_action, a.public_key, a.encrypted_secret
  FROM (SELECT 1) one
  LEFT JOIN public.payment_accounts a ON a.sub_account_id = s.sub_account_id AND a.provider = s.provider;
END; $$;
--> statement-breakpoint

-- Server: the provider's answer. Returns paused | resumed | failed.
CREATE FUNCTION app.subscription_pause_result(p_id uuid, p_ok boolean, p_error text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s record;
BEGIN
  SELECT * INTO s FROM public.subscriptions WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR s.pause_action IS NULL THEN RETURN NULL; END IF;
  IF NOT p_ok THEN
    UPDATE public.subscriptions SET pause_action = NULL, pause_requested_at = NULL, pause_sent_at = NULL,
      last_error = left(coalesce(p_error, 'The payment provider refused.'), 500)
    WHERE id = s.id;
    RETURN 'failed';
  END IF;
  UPDATE public.subscriptions SET last_error = NULL, pause_action = NULL,
    paused_at = CASE WHEN s.pause_action = 'pause' THEN coalesce(s.paused_at, now()) ELSE NULL END
  WHERE id = s.id;
  PERFORM app.subscription_note(s.id, 'Subscription for "' || s.product_name || '" '
    || CASE WHEN s.pause_action = 'pause' THEN 'paused: no charges until it''s resumed' ELSE 'resumed' END);
  RETURN CASE WHEN s.pause_action = 'pause' THEN 'paused' ELSE 'resumed' END;
END; $$;
--> statement-breakpoint

-- Server, after a verified webhook: the provider says the subscription was paused or resumed (also when done in the
-- provider's dashboard). Adds a contact note when it changes.
CREATE FUNCTION app.subscription_paused(p_sub_account_id uuid, p_provider text, p_provider_sub_id text, p_our_id uuid, p_paused boolean) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_id uuid; s record;
BEGIN
  v_id := app.find_subscription(p_sub_account_id, p_provider, p_provider_sub_id, p_our_id);
  IF v_id IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO s FROM public.subscriptions WHERE id = v_id FOR UPDATE;
  IF s.status <> 'active' OR (s.paused_at IS NOT NULL) = p_paused THEN RETURN v_id; END IF;
  UPDATE public.subscriptions SET paused_at = CASE WHEN p_paused THEN now() END WHERE id = v_id;
  PERFORM app.subscription_note(v_id, 'Subscription for "' || s.product_name || '" '
    || CASE WHEN p_paused THEN 'paused at ' || initcap(s.provider) || ': no charges until it''s resumed' ELSE 'resumed at ' || initcap(s.provider) END);
  RETURN v_id;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.subscription_pause_claim(uuid), app.subscription_pause_result(uuid, boolean, text),
  app.subscription_paused(uuid, text, text, uuid, boolean) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.subscription_pause_claim(uuid), app.subscription_pause_result(uuid, boolean, text),
  app.subscription_paused(uuid, text, text, uuid, boolean) TO app_service;
--> statement-breakpoint

-- A paused subscription can't change plan (resume it first).
CREATE OR REPLACE FUNCTION app.plan_change_problem(p_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE
    WHEN s.id IS NULL THEN 'subscription not found'
    WHEN s.billing <> 'subscription' THEN 'instalment plans can''t change plan'
    WHEN s.status <> 'active' OR s.provider_subscription_id IS NULL THEN 'only an active subscription can change plan'
    WHEN s.paid_count = 0 AND s.trial_ends_at IS NOT NULL THEN 'the plan can be changed after the free trial'
    WHEN s.cancel_at_period_end OR s.cancel_requested_at IS NOT NULL THEN 'this subscription is being cancelled'
    WHEN s.change_requested_at IS NOT NULL THEN CASE WHEN s.change_confirmed_at IS NOT NULL
      THEN 'a plan change is already scheduled for the next renewal' ELSE 'a plan change is already on its way' END
    WHEN s.paused_at IS NOT NULL OR s.pause_action = 'pause' THEN 'this subscription is paused: resume it first'
    END
  FROM (SELECT 1) one LEFT JOIN public.subscriptions s ON s.id = p_id;
$$;
--> statement-breakpoint

-- The buyer's My account says when a subscription is paused (and shows no next charge).
CREATE OR REPLACE FUNCTION app.student_subscriptions(p_sub_account_id uuid, p_contact_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'id', s.id, 'product_name', s.product_name, 'billing', s.billing, 'status', s.status, 'amount', s.amount, 'currency', s.currency,
    'interval', s.interval, 'interval_count', s.interval_count, 'total_count', s.total_count, 'paid_count', s.paid_count,
    'current_period_end', s.current_period_end, 'ended_at', s.ended_at,
    'ending', s.cancel_at_period_end OR (s.cancel_requested_at IS NOT NULL AND s.cancel_mode = 'period_end'),
    'trial_ends_at', CASE WHEN s.paid_count = 0 AND s.trial_ends_at > now() THEN s.trial_ends_at END,
    'plans', app.plan_options(s.id),
    'switching_to', CASE WHEN s.change_requested_at IS NOT NULL THEN (SELECT p.name FROM public.products p WHERE p.id = s.change_product_id) END,
    'paused_at', CASE WHEN s.status = 'active' THEN s.paused_at END)
    ORDER BY s.created_at DESC), '[]'::jsonb)
  FROM public.subscriptions s
  WHERE s.sub_account_id = p_sub_account_id AND s.contact_id = p_contact_id AND s.status <> 'pending';
$$;
