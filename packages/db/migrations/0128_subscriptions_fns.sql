-- Subscriptions and instalments (docs/PAYMENTS.md "Subscriptions and instalments"). A product can
-- be charged every week, month or year until cancelled, or a set number of times (instalments),
-- through the client's own Razorpay Subscriptions or Stripe Billing. Every charge becomes a paid
-- order (mark_order_paid), so tags, notes, courses, communities and refunds work as for one-time
-- sales. Only the server's app_service functions below write subscriptions, after a signed webhook
-- or a check with the provider.

CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.subscriptions FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE ON public.subscriptions FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.subscriptions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.subscriptions FROM anon;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.subscriptions FROM authenticated;
--> statement-breakpoint
CREATE POLICY subscriptions_select ON public.subscriptions FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'payments'));
--> statement-breakpoint


-- Admins can see whether a webhook secret is saved (not the secret): recurring products need it.
GRANT SELECT (has_webhook_secret) ON public.payment_accounts TO authenticated;
--> statement-breakpoint


-- Recurring products are one product per payment: no order bump on them, they can't be another
-- product's bump, and they can't sell a client plan (that runs its own onboarding once).
CREATE FUNCTION app.check_product_billing() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.billing <> 'one_time' THEN
    IF NEW.bump_product_id IS NOT NULL THEN
      RAISE EXCEPTION 'subscriptions and instalments can''t have an order bump' USING ERRCODE = '22023';
    END IF;
    IF NEW.saas_plan_id IS NOT NULL THEN
      RAISE EXCEPTION 'a product that sells a client plan must be a one-time price' USING ERRCODE = '22023';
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
REVOKE ALL ON FUNCTION app.check_product_billing() FROM public;
--> statement-breakpoint
CREATE TRIGGER check_billing BEFORE INSERT OR UPDATE OF billing, bump_product_id, saas_plan_id, amount, currency, billing_interval, billing_interval_count
  ON public.products FOR EACH ROW EXECUTE FUNCTION app.check_product_billing();
--> statement-breakpoint


-- Checkout: how a product is billed, its cached Razorpay plan and whether webhooks are set up
-- (renewals only arrive by webhook, so recurring checkouts need the signing secret).
CREATE FUNCTION app.get_billing(p_product_id uuid)
RETURNS TABLE (billing text, billing_interval text, billing_interval_count int, instalment_count int, end_revokes_access boolean,
  razorpay_plan_id text, razorpay_plan_key text, has_webhook_secret boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p.billing, p.billing_interval, p.billing_interval_count, p.instalment_count, p.end_revokes_access,
    p.razorpay_plan_id, p.razorpay_plan_key, coalesce(pa.encrypted_webhook_secret IS NOT NULL, false)
  FROM public.products p
  LEFT JOIN public.payment_accounts pa ON pa.sub_account_id = p.sub_account_id AND pa.provider = p.provider
  WHERE p.id = p_product_id;
$$;
--> statement-breakpoint
CREATE FUNCTION app.save_razorpay_plan(p_product_id uuid, p_plan_id text, p_plan_key text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.products SET razorpay_plan_id = left(p_plan_id, 100), razorpay_plan_key = left(p_plan_key, 200) WHERE id = p_product_id;
$$;
--> statement-breakpoint


-- Records a subscription checkout the server just created with the provider (status pending).
CREATE FUNCTION app.create_subscription_checkout(p_id uuid, p_product_id uuid, p_provider_ref text, p_provider_subscription_id text,
  p_customer jsonb, p_amount int)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE p record;
BEGIN
  SELECT * INTO p FROM public.products WHERE id = p_product_id AND status = 'active' AND billing <> 'one_time';
  IF NOT FOUND THEN RAISE EXCEPTION 'product not available' USING ERRCODE = 'P0002'; END IF;
  IF pg_column_size(p_customer) > 2000 OR length(p_provider_ref) > 200 OR length(p_provider_subscription_id) > 200 THEN
    RAISE EXCEPTION 'too large' USING ERRCODE = '22001';
  END IF;
  IF p.amount <> p_amount THEN RAISE EXCEPTION 'the price changed, please try again' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.subscriptions (id, agency_id, sub_account_id, product_id, product_name, provider, provider_ref, provider_subscription_id,
    billing, amount, currency, interval, interval_count, total_count, end_revokes_access, customer)
  VALUES (p_id, p.agency_id, p.sub_account_id, p.id, p.name, p.provider, p_provider_ref, p_provider_subscription_id,
    p.billing, p.amount, p.currency, p.billing_interval, p.billing_interval_count,
    CASE WHEN p.billing = 'instalments' THEN p.instalment_count END, p.end_revokes_access,
    jsonb_build_object('name', left(p_customer ->> 'name', 120), 'email', lower(left(p_customer ->> 'email', 200)), 'phone', left(p_customer ->> 'phone', 40)));
END; $$;
--> statement-breakpoint


-- The buyer's return from Stripe's checkout: what's needed to confirm it and show the thank-you.
CREATE FUNCTION app.get_subscription_checkout(p_id uuid)
RETURNS TABLE (id uuid, sub_account_id uuid, status text, provider text, provider_ref text, provider_subscription_id text,
  amount int, currency text, product_name text, billing text, "interval" text, interval_count int, total_count int, paid_count int,
  success_message text, redirect_url text, business_name text, encrypted_secret text, public_key text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT s.id, s.sub_account_id, s.status, s.provider, s.provider_ref, s.provider_subscription_id, s.amount, s.currency, s.product_name,
    s.billing, s.interval, s.interval_count, s.total_count, s.paid_count, p.success_message, p.redirect_url, sa.name,
    pa.encrypted_secret, pa.public_key
  FROM public.subscriptions s
  JOIN public.sub_accounts sa ON sa.id = s.sub_account_id
  LEFT JOIN public.products p ON p.id = s.product_id
  LEFT JOIN public.payment_accounts pa ON pa.sub_account_id = s.sub_account_id AND pa.provider = s.provider
  WHERE s.id = p_id;
$$;
--> statement-breakpoint


-- Internal: find a subscription from a webhook (our id from the provider's notes / metadata, or the
-- provider's subscription id) and remember the provider's id the first time it's seen.
CREATE FUNCTION app.find_subscription(p_sub_account_id uuid, p_provider text, p_provider_sub_id text, p_our_id uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_id uuid;
BEGIN
  IF p_our_id IS NOT NULL THEN
    SELECT s.id INTO v_id FROM public.subscriptions s WHERE s.id = p_our_id AND s.sub_account_id = p_sub_account_id AND s.provider = p_provider;
  END IF;
  IF v_id IS NULL AND p_provider_sub_id IS NOT NULL THEN
    SELECT s.id INTO v_id FROM public.subscriptions s
    WHERE s.sub_account_id = p_sub_account_id AND s.provider = p_provider
      AND (s.provider_subscription_id = p_provider_sub_id OR s.provider_ref = p_provider_sub_id)
    LIMIT 1;
  END IF;
  IF v_id IS NOT NULL AND p_provider_sub_id IS NOT NULL THEN
    UPDATE public.subscriptions SET provider_subscription_id = left(p_provider_sub_id, 200)
    WHERE id = v_id AND provider_subscription_id IS NULL;
  END IF;
  RETURN v_id;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.find_subscription(uuid, text, text, uuid) FROM public;
--> statement-breakpoint


-- Internal: a contact note about a subscription.
CREATE FUNCTION app.subscription_note(p_id uuid, p_body text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
  SELECT s.agency_id, s.sub_account_id, s.contact_id, left(p_body, 1000) FROM public.subscriptions s WHERE s.id = p_id AND s.contact_id IS NOT NULL;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.subscription_note(uuid, text) FROM public;
--> statement-breakpoint


-- Internal: move a subscription to active, past_due, cancelled or completed (idempotent), with the
-- note, the automations and, when a subscription ends early, the access it gave.
CREATE FUNCTION app.set_subscription_state(p_id uuid, p_status text, p_period_end timestamptz, p_cancel_at_period_end boolean) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s record; v_new text; v_what text;
BEGIN
  SELECT * INTO s FROM public.subscriptions WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  UPDATE public.subscriptions SET current_period_end = coalesce(p_period_end, current_period_end),
    cancel_at_period_end = coalesce(p_cancel_at_period_end, cancel_at_period_end)
  WHERE id = s.id;
  v_what := CASE WHEN s.billing = 'instalments' THEN 'Instalment plan' ELSE 'Subscription' END || ' for "' || s.product_name || '"';

  IF p_status = 'active' THEN
    IF s.status IN ('pending', 'past_due') THEN
      UPDATE public.subscriptions SET status = 'active', started_at = coalesce(started_at, now()), last_error = NULL WHERE id = s.id;
    END IF;

  ELSIF p_status = 'past_due' THEN
    IF s.status = 'active' THEN
      UPDATE public.subscriptions SET status = 'past_due' WHERE id = s.id;
      PERFORM app.subscription_note(s.id, 'A payment for the ' || lower(left(v_what, 1)) || substr(v_what, 2) || ' failed at '
        || initcap(s.provider) || '. ' || initcap(s.provider) || ' retries it automatically.');
      IF s.contact_id IS NOT NULL THEN
        PERFORM app.enroll_contact(s.sub_account_id, s.contact_id, 'subscription_payment_failed', s.product_id::text, NULL);
      END IF;
    END IF;

  ELSIF p_status IN ('cancelled', 'completed') THEN
    IF s.status IN ('cancelled', 'completed') THEN RETURN; END IF;
    v_new := CASE WHEN p_status = 'completed' OR (s.total_count IS NOT NULL AND s.paid_count >= s.total_count) THEN 'completed' ELSE 'cancelled' END;
    UPDATE public.subscriptions SET status = v_new, ended_at = now(), cancel_at_period_end = false WHERE id = s.id;
    IF s.status = 'pending' OR s.contact_id IS NULL THEN RETURN; END IF;
    IF v_new = 'cancelled' AND s.end_revokes_access
      -- Another live subscription to the same product keeps the access.
      AND NOT EXISTS (SELECT 1 FROM public.subscriptions o WHERE o.contact_id = s.contact_id AND o.product_id = s.product_id
                      AND o.id <> s.id AND o.status IN ('active', 'past_due')) THEN
      UPDATE public.course_enrollments e SET status = 'revoked'
      WHERE e.contact_id = s.contact_id AND e.source = 'payment' AND e.status = 'active'
        AND e.course_id = (SELECT p.course_id FROM public.products p WHERE p.id = s.product_id);
      UPDATE public.community_members m SET status = 'removed'
      WHERE m.contact_id = s.contact_id AND m.source = 'payment' AND m.status = 'active'
        AND m.community_id = (SELECT p.community_id FROM public.products p WHERE p.id = s.product_id);
    END IF;
    PERFORM app.subscription_note(s.id, v_what
      || CASE WHEN v_new = 'completed' THEN ' completed (' || s.paid_count || ' payments)'
              ELSE ' ended after ' || s.paid_count || ' payment' || CASE WHEN s.paid_count = 1 THEN '' ELSE 's' END
                || CASE WHEN s.end_revokes_access THEN '. Course and community access removed' ELSE '' END END);
    PERFORM app.enroll_contact(s.sub_account_id, s.contact_id, 'subscription_ended', s.product_id::text, NULL);
  END IF;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.set_subscription_state(uuid, text, timestamptz, boolean) FROM public;
--> statement-breakpoint


-- Server, after a verified webhook or a check with the provider: a charge went through. Records it
-- as a paid order once per charge (p_charge_ref: Razorpay payment id or Stripe invoice id).
CREATE FUNCTION app.subscription_charged(p_sub_account_id uuid, p_provider text, p_provider_sub_id text, p_our_id uuid,
  p_charge_ref text, p_payment_id text, p_amount int, p_period_end timestamptz)
RETURNS TABLE (subscription_id uuid, order_id uuid, seq int, completed boolean, needs_cancel boolean, is_new boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s record; v_id uuid; v_order uuid; v_seq int; v_done boolean; v_contact uuid; v_cancel boolean := false;
BEGIN
  IF p_charge_ref IS NULL OR length(p_charge_ref) > 200 THEN RETURN; END IF;
  v_id := app.find_subscription(p_sub_account_id, p_provider, p_provider_sub_id, p_our_id);
  IF v_id IS NULL THEN RETURN; END IF;
  SELECT * INTO s FROM public.subscriptions WHERE id = v_id FOR UPDATE;

  SELECT o.id, o.subscription_seq INTO v_order, v_seq FROM public.orders o WHERE o.provider = p_provider AND o.provider_ref = p_charge_ref;
  IF v_order IS NOT NULL THEN
    RETURN QUERY SELECT s.id, v_order, v_seq, s.status = 'completed', false, false;
    RETURN;
  END IF;

  v_seq := s.paid_count + 1;
  v_order := gen_random_uuid();
  INSERT INTO public.orders (id, agency_id, sub_account_id, product_id, product_name, amount, currency, provider, provider_ref, customer,
    subtotal, subscription_id, subscription_seq)
  VALUES (v_order, s.agency_id, s.sub_account_id, s.product_id, s.product_name, coalesce(nullif(p_amount, 0), s.amount), s.currency,
    s.provider, p_charge_ref, s.customer, coalesce(nullif(p_amount, 0), s.amount), s.id, v_seq);
  PERFORM app.mark_order_paid(s.sub_account_id, s.provider, p_charge_ref, p_payment_id);
  SELECT o.contact_id INTO v_contact FROM public.orders o WHERE o.id = v_order;

  v_done := s.total_count IS NOT NULL AND v_seq >= s.total_count;
  -- Stripe keeps charging until told to stop: after the last instalment the server asks it to end
  -- the subscription at the end of the period.
  v_cancel := v_done AND s.provider = 'stripe' AND NOT s.cancel_at_period_end AND s.status <> 'completed';
  UPDATE public.subscriptions SET paid_count = v_seq, contact_id = coalesce(v_contact, contact_id),
    status = CASE WHEN v_done THEN 'completed' ELSE 'active' END,
    started_at = coalesce(started_at, now()), ended_at = CASE WHEN v_done THEN coalesce(ended_at, now()) END,
    current_period_end = coalesce(p_period_end, current_period_end), last_error = NULL,
    cancel_requested_at = CASE WHEN v_cancel THEN now() ELSE cancel_requested_at END,
    cancel_mode = CASE WHEN v_cancel THEN 'period_end' ELSE cancel_mode END,
    cancel_sent_at = CASE WHEN v_cancel THEN NULL ELSE cancel_sent_at END
  WHERE id = s.id;

  IF v_done AND s.status <> 'completed' THEN
    PERFORM app.subscription_note(s.id, 'All ' || s.total_count || ' instalments of "' || s.product_name || '" paid');
    IF v_contact IS NOT NULL THEN
      PERFORM app.enroll_contact(s.sub_account_id, v_contact, 'subscription_ended', s.product_id::text, NULL);
    END IF;
  END IF;
  RETURN QUERY SELECT s.id, v_order, v_seq, v_done, v_cancel, true;
END; $$;
--> statement-breakpoint


-- Server, after a verified webhook: the provider says the subscription is active, past due,
-- cancelled or completed.
CREATE FUNCTION app.subscription_status(p_sub_account_id uuid, p_provider text, p_provider_sub_id text, p_our_id uuid,
  p_status text, p_period_end timestamptz, p_cancel_at_period_end boolean)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_id uuid;
BEGIN
  IF p_status NOT IN ('active', 'past_due', 'cancelled', 'completed') THEN RAISE EXCEPTION 'bad status' USING ERRCODE = '22023'; END IF;
  v_id := app.find_subscription(p_sub_account_id, p_provider, p_provider_sub_id, p_our_id);
  IF v_id IS NULL THEN RETURN NULL; END IF;
  PERFORM app.set_subscription_state(v_id, p_status, p_period_end, p_cancel_at_period_end);
  RETURN v_id;
END; $$;
--> statement-breakpoint


-- Someone with payments.manage cancels a buyer's subscription, now or at the end of the paid
-- period. This records the request; the server sends it with the client's keys.
CREATE FUNCTION app.request_subscription_cancel(p_id uuid, p_at_period_end boolean) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s record;
BEGIN
  SELECT * INTO s FROM public.subscriptions WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR NOT app.can(s.sub_account_id, 'payments.manage') THEN
    RAISE EXCEPTION 'you don''t have permission to cancel subscriptions' USING ERRCODE = '42501';
  END IF;
  IF s.status NOT IN ('pending', 'active', 'past_due') THEN RAISE EXCEPTION 'this subscription has already ended' USING ERRCODE = '22023'; END IF;
  IF s.cancel_requested_at IS NOT NULL AND s.cancel_sent_at IS NULL AND s.cancel_requested_at > now() - interval '5 minutes' THEN
    RAISE EXCEPTION 'a cancellation is already on its way' USING ERRCODE = '22023';
  END IF;
  -- A checkout that was never completed has nothing to cancel at the provider.
  IF s.status = 'pending' AND s.provider_subscription_id IS NULL THEN
    UPDATE public.subscriptions SET cancel_requested_at = now(), cancel_requested_by = auth.uid(), cancel_mode = 'now', cancel_sent_at = now()
    WHERE id = s.id;
    PERFORM app.set_subscription_state(s.id, 'cancelled', NULL, NULL);
    RETURN 'cancelled';
  END IF;
  UPDATE public.subscriptions SET cancel_requested_at = now(), cancel_requested_by = auth.uid(),
    cancel_mode = CASE WHEN p_at_period_end AND s.status <> 'pending' THEN 'period_end' ELSE 'now' END, cancel_sent_at = NULL, last_error = NULL
  WHERE id = s.id;
  RETURN 'requested';
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.request_subscription_cancel(uuid, boolean) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.request_subscription_cancel(uuid, boolean) TO authenticated;
--> statement-breakpoint


-- Server: take a cancellation (once) and get what's needed to send it.
CREATE FUNCTION app.subscription_cancel_claim(p_id uuid)
RETURNS TABLE (id uuid, provider text, provider_subscription_id text, cancel_mode text, public_key text, encrypted_secret text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s record;
BEGIN
  UPDATE public.subscriptions x SET cancel_sent_at = now()
  WHERE x.id = p_id AND x.cancel_requested_at IS NOT NULL AND x.cancel_sent_at IS NULL AND x.provider_subscription_id IS NOT NULL
    AND (x.status IN ('pending', 'active', 'past_due') OR (x.status = 'completed' AND x.cancel_mode = 'period_end'))
  RETURNING x.* INTO s;
  IF NOT FOUND THEN RETURN; END IF;
  RETURN QUERY SELECT s.id, s.provider, s.provider_subscription_id, s.cancel_mode, a.public_key, a.encrypted_secret
  FROM (SELECT 1) one
  LEFT JOIN public.payment_accounts a ON a.sub_account_id = s.sub_account_id AND a.provider = s.provider;
END; $$;
--> statement-breakpoint


-- Server: the provider's answer to a cancellation.
CREATE FUNCTION app.subscription_cancel_result(p_id uuid, p_ok boolean, p_error text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s record;
BEGIN
  SELECT * INTO s FROM public.subscriptions WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF NOT p_ok THEN
    UPDATE public.subscriptions SET cancel_requested_at = NULL, cancel_sent_at = NULL, cancel_mode = NULL,
      last_error = left(coalesce(p_error, 'The payment provider refused the cancellation.'), 500)
    WHERE id = s.id;
    RETURN 'failed';
  END IF;
  UPDATE public.subscriptions SET last_error = NULL WHERE id = s.id;
  IF s.cancel_mode = 'now' THEN
    PERFORM app.set_subscription_state(s.id, 'cancelled', NULL, NULL);
    RETURN 'cancelled';
  END IF;
  UPDATE public.subscriptions SET cancel_at_period_end = true WHERE id = s.id;
  IF s.status <> 'completed' THEN
    PERFORM app.subscription_note(s.id, 'Subscription for "' || s.product_name || '" set to end on '
      || coalesce(to_char(s.current_period_end, 'DD Mon YYYY'), 'the end of the paid period'));
  END IF;
  RETURN 'period_end';
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.get_billing(uuid), app.save_razorpay_plan(uuid, text, text),
  app.create_subscription_checkout(uuid, uuid, text, text, jsonb, int), app.get_subscription_checkout(uuid),
  app.subscription_charged(uuid, text, text, uuid, text, text, int, timestamptz),
  app.subscription_status(uuid, text, text, uuid, text, timestamptz, boolean),
  app.subscription_cancel_claim(uuid), app.subscription_cancel_result(uuid, boolean, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.get_billing(uuid), app.save_razorpay_plan(uuid, text, text),
  app.create_subscription_checkout(uuid, uuid, text, text, jsonb, int), app.get_subscription_checkout(uuid),
  app.subscription_charged(uuid, text, text, uuid, text, text, int, timestamptz),
  app.subscription_status(uuid, text, text, uuid, text, timestamptz, boolean),
  app.subscription_cancel_claim(uuid), app.subscription_cancel_result(uuid, boolean, text) TO app_service;
--> statement-breakpoint


-- Paid: a subscription charge says which payment it is ("payment 2 of 6").
CREATE OR REPLACE FUNCTION app.mark_order_paid(p_sub_account_id uuid, p_provider text, p_provider_ref text, p_payment_id text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  o record;
  v_contact uuid;
  v_tags text[];
  v_bump_name text;
  v_total int;
BEGIN
  SELECT * INTO o FROM public.orders
  WHERE sub_account_id = p_sub_account_id AND provider = p_provider AND provider_ref = p_provider_ref
  FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF o.status = 'paid' THEN RETURN o.id; END IF;

  SELECT coalesce(p.tags, '{}') || ARRAY['customer'] INTO v_tags FROM public.products p WHERE p.id = o.product_id;
  IF o.bump_product_id IS NOT NULL THEN
    SELECT b.name, v_tags || coalesce(b.tags, '{}') INTO v_bump_name, v_tags FROM public.products b WHERE b.id = o.bump_product_id;
  END IF;
  IF o.subscription_id IS NOT NULL THEN
    SELECT s.total_count INTO v_total FROM public.subscriptions s WHERE s.id = o.subscription_id;
  END IF;
  v_contact := app.upsert_public_contact(o.agency_id, o.sub_account_id,
    jsonb_build_object('first_name', split_part(o.customer ->> 'name', ' ', 1),
      'last_name', nullif(substr(o.customer ->> 'name', length(split_part(o.customer ->> 'name', ' ', 1)) + 2), ''),
      'email', o.customer ->> 'email', 'phone', o.customer ->> 'phone'),
    coalesce(v_tags, ARRAY['customer']), 'Payment: ' || o.product_name);
  UPDATE public.orders SET status = 'paid', paid_at = now(), provider_payment_id = left(p_payment_id, 200), contact_id = v_contact
  WHERE id = o.id;
  INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
  VALUES (o.agency_id, o.sub_account_id, v_contact,
    'Paid ' || o.currency || ' ' || to_char(o.amount / 100.0, 'FM999999990.00') || ' for "' || o.product_name || '"'
      || CASE WHEN o.subscription_seq IS NOT NULL THEN ' (payment ' || o.subscription_seq || coalesce(' of ' || v_total, '') || ')' ELSE '' END
      || CASE WHEN v_bump_name IS NOT NULL THEN ' + order bump "' || v_bump_name || '"' ELSE '' END
      || CASE WHEN o.coupon_code IS NOT NULL THEN ' with coupon ' || o.coupon_code || ' (' || to_char(o.discount / 100.0, 'FM999999990.00') || ' off)' ELSE '' END
      || ' (' || initcap(o.provider) || ' ' || coalesce(p_payment_id, '') || ')');
  RETURN o.id;
END;
$$;
--> statement-breakpoint


-- Paid: the first payment of a subscription starts "Payment received" automations; later ones start
-- "Subscription renewed". Every paid charge (re)grants the course and community.
CREATE OR REPLACE FUNCTION app.on_order_paid() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE p record;
BEGIN
  IF NEW.status = 'paid' AND OLD.status <> 'paid' AND NEW.contact_id IS NOT NULL THEN
    SELECT pr.course_id, pr.community_id INTO p FROM public.products pr WHERE pr.id = NEW.product_id;
    IF p.course_id IS NOT NULL THEN PERFORM app.grant_course(p.course_id, NEW.contact_id, 'payment'); END IF;
    IF p.community_id IS NOT NULL THEN PERFORM app.grant_community(p.community_id, NEW.contact_id, 'payment'); END IF;
    IF coalesce(NEW.subscription_seq, 1) = 1 THEN
      PERFORM app.enroll_contact(NEW.sub_account_id, NEW.contact_id, 'order_paid', NEW.product_id::text, NULL);
    ELSE
      PERFORM app.enroll_contact(NEW.sub_account_id, NEW.contact_id, 'subscription_renewed', NEW.product_id::text, NULL);
    END IF;
    IF NEW.bump_product_id IS NOT NULL THEN
      SELECT pr.course_id, pr.community_id INTO p FROM public.products pr WHERE pr.id = NEW.bump_product_id;
      IF p.course_id IS NOT NULL THEN PERFORM app.grant_course(p.course_id, NEW.contact_id, 'payment'); END IF;
      IF p.community_id IS NOT NULL THEN PERFORM app.grant_community(p.community_id, NEW.contact_id, 'payment'); END IF;
      PERFORM app.enroll_contact(NEW.sub_account_id, NEW.contact_id, 'order_paid', NEW.bump_product_id::text, NULL);
    END IF;
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint


-- Subscription events can start automations (narrowed to one product).
CREATE OR REPLACE FUNCTION app.enroll_contact(p_sub_account_id uuid, p_contact_id uuid, p_type text, p_ref text, p_tag text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r record;
BEGIN
  -- The same event may complete other runs first (exit goals).
  PERFORM app.exit_workflows(p_sub_account_id, p_contact_id, p_type, p_tag);
  FOR r IN
    SELECT w.id, w.agency_id FROM public.workflows w
    WHERE w.sub_account_id = p_sub_account_id AND w.status = 'active' AND w.trigger ->> 'type' = p_type
      AND CASE p_type
        WHEN 'form_submitted' THEN coalesce(w.trigger ->> 'formId', '') IN ('', p_ref)
        WHEN 'form_started' THEN coalesce(w.trigger ->> 'formId', '') IN ('', p_ref)
        WHEN 'appointment_booked' THEN coalesce(w.trigger ->> 'calendarId', '') IN ('', p_ref)
        WHEN 'appointment_no_show' THEN coalesce(w.trigger ->> 'calendarId', '') IN ('', p_ref)
        WHEN 'appointment_completed' THEN coalesce(w.trigger ->> 'calendarId', '') IN ('', p_ref)
        -- p_ref is "<course id>:<module number>" (1 = the course's first module).
        WHEN 'module_completed' THEN coalesce(w.trigger ->> 'courseId', '') IN ('', split_part(p_ref, ':', 1))
          AND coalesce(nullif(w.trigger ->> 'moduleNumber', ''), '0') IN ('0', split_part(p_ref, ':', 2))
        WHEN 'order_paid' THEN coalesce(w.trigger ->> 'productId', '') IN ('', p_ref)
        WHEN 'order_refunded' THEN coalesce(w.trigger ->> 'productId', '') IN ('', p_ref)
        WHEN 'subscription_renewed' THEN coalesce(w.trigger ->> 'productId', '') IN ('', p_ref)
        WHEN 'subscription_payment_failed' THEN coalesce(w.trigger ->> 'productId', '') IN ('', p_ref)
        WHEN 'subscription_ended' THEN coalesce(w.trigger ->> 'productId', '') IN ('', p_ref)
        WHEN 'tag_added' THEN lower(w.trigger ->> 'tag') = lower(p_tag)
        WHEN 'webinar_registered' THEN coalesce(w.trigger ->> 'webinarId', '') IN ('', p_ref)
        WHEN 'webinar_attended' THEN coalesce(w.trigger ->> 'webinarId', '') IN ('', p_ref)
        WHEN 'webinar_missed' THEN coalesce(w.trigger ->> 'webinarId', '') IN ('', p_ref)
        WHEN 'webinar_offer_clicked' THEN coalesce(w.trigger ->> 'webinarId', '') IN ('', p_ref)
        WHEN 'trigger_link_clicked' THEN coalesce(w.trigger ->> 'linkId', '') IN ('', p_ref)
        ELSE true END
  LOOP
    WITH ins AS (
      INSERT INTO public.workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id)
      VALUES (r.agency_id, p_sub_account_id, r.id, p_contact_id)
      ON CONFLICT (workflow_id, contact_id) WHERE status = 'active' DO NOTHING
      RETURNING id
    )
    INSERT INTO public.workflow_events (agency_id, sub_account_id, workflow_id, enrollment_id, contact_id, kind, detail)
    SELECT r.agency_id, p_sub_account_id, r.id, ins.id, p_contact_id, 'enrolled', p_type FROM ins;
  END LOOP;
END;
$$;
