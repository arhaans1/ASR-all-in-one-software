ALTER TABLE "payment_accounts" DROP CONSTRAINT "payment_accounts_provider_check";--> statement-breakpoint
ALTER TABLE "products" DROP CONSTRAINT "products_provider_check";--> statement-breakpoint
ALTER TABLE "products" DROP CONSTRAINT "products_recurring_provider_check";--> statement-breakpoint
ALTER TABLE "subscriptions" DROP CONSTRAINT "subscriptions_provider_check";--> statement-breakpoint
CREATE INDEX "subscriptions_paypal_ending_idx" ON "subscriptions" USING btree ("current_period_end") WHERE "subscriptions"."provider" = 'paypal' and "subscriptions"."cancel_at_period_end";--> statement-breakpoint
ALTER TABLE "payment_accounts" ADD CONSTRAINT "payment_accounts_provider_check" CHECK ("payment_accounts"."provider" in ('razorpay', 'stripe', 'payu', 'cashfree', 'instamojo', 'paypal'));--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_paypal_currency_check" CHECK ("products"."provider" <> 'paypal' or "products"."currency" in ('USD', 'EUR', 'GBP', 'SGD', 'AUD'));--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_provider_check" CHECK ("products"."provider" in ('razorpay', 'stripe', 'payu', 'cashfree', 'instamojo', 'paypal'));--> statement-breakpoint
ALTER TABLE "products" ADD CONSTRAINT "products_recurring_provider_check" CHECK ("products"."billing" = 'one_time' or "products"."provider" in ('razorpay', 'stripe', 'paypal'));--> statement-breakpoint
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_provider_check" CHECK ("subscriptions"."provider" in ('razorpay', 'stripe', 'paypal'));--> statement-breakpoint

-- PayPal (docs/PAYMENTS.md "PayPal"): one-time payments, subscriptions and instalments into the client's own PayPal
-- Business account. PayPal takes neither INR nor AED, and nothing is ever converted: such a price can't use PayPal.
-- Every function below is for the server (app_service, withService) unless it already had other callers.

-- Whether a gateway can take a currency. Only PayPal's own limits are here; the other gateways' checks stay as they were.
CREATE FUNCTION app.gateway_takes(p_provider text, p_currency text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT p_provider <> 'paypal' OR p_currency IN ('USD', 'EUR', 'GBP', 'SGD', 'AUD');
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.gateway_takes(text, text) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.gateway_takes(text, text) TO app_service;
--> statement-breakpoint

-- What checking a PayPal webhook needs: PayPal verifies its own signature, asked with the account's keys and webhook id.
CREATE FUNCTION app.payment_webhook_account(p_sub_account_id uuid, p_provider text)
RETURNS TABLE (public_key text, encrypted_secret text, encrypted_webhook_secret text, test_mode boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT pa.public_key, pa.encrypted_secret, pa.encrypted_webhook_secret, pa.test_mode <> 0
  FROM public.payment_accounts pa WHERE pa.sub_account_id = p_sub_account_id AND pa.provider = p_provider;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.payment_webhook_account(uuid, text) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.payment_webhook_account(uuid, text) TO app_service;
--> statement-breakpoint

-- Another try at a pending payment: PayPal's orders lapse after a few hours, so they get a new reference like PayU's.
CREATE OR REPLACE FUNCTION app.order_new_ref(p_order_id uuid, p_old_ref text, p_ref text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE o record;
BEGIN
  IF length(p_ref) > 200 THEN RAISE EXCEPTION 'too large' USING ERRCODE = '22001'; END IF;
  SELECT id, status, provider, provider_ref INTO o FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND OR o.provider NOT IN ('payu', 'paypal') OR o.status <> 'pending' THEN RETURN NULL; END IF;
  -- Another tab got there first: its new reference is the one to use.
  IF o.provider_ref <> p_old_ref THEN RETURN o.provider_ref; END IF;
  UPDATE public.orders SET provider_ref = p_ref, fallback_ref = p_old_ref WHERE id = o.id;
  RETURN p_ref;
END; $function$;
--> statement-breakpoint

-- A document can be paid online when a connected gateway takes its currency.
CREATE OR REPLACE FUNCTION app.document_payable(d billing_documents)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE v_rec jsonb;
BEGIN
  IF NOT (d.payment_link AND d.total > 0 AND d.paid_at IS NULL AND d.status <> 'void' AND jsonb_array_length(d.lines) > 0
    AND CASE d.kind WHEN 'invoice' THEN d.status IN ('sent', 'viewed') WHEN 'estimate' THEN d.status = 'accepted'
      WHEN 'contract' THEN d.status = 'signed' ELSE false END
    AND EXISTS (SELECT 1 FROM public.payment_accounts pa WHERE pa.sub_account_id = d.sub_account_id
      AND app.gateway_takes(pa.provider, d.currency))) THEN
    RETURN false;
  END IF;
  v_rec := app.document_recurring(d);
  IF v_rec IS NULL THEN RETURN true; END IF;
  RETURN NOT v_rec ? 'error' AND EXISTS (
    SELECT 1 FROM public.payment_accounts pa WHERE pa.sub_account_id = d.sub_account_id AND pa.has_webhook_secret
      -- PayPal is only used when neither Razorpay nor Stripe is connected (app.document_checkout).
      AND (pa.provider <> 'paypal' OR (app.gateway_takes(pa.provider, d.currency) AND NOT EXISTS (
        SELECT 1 FROM public.payment_accounts o WHERE o.sub_account_id = d.sub_account_id AND o.provider IN ('razorpay', 'stripe')))));
END; $function$;
--> statement-breakpoint

-- Paying a document online: PayPal comes last, for the currencies it takes.
CREATE OR REPLACE FUNCTION app.document_checkout(p_id uuid)
 RETURNS TABLE(document_id uuid, sub_account_id uuid, label text, amount integer, currency text, customer jsonb, provider text, public_key text, encrypted_secret text, pending_order_id uuid, pending_url text, recurring jsonb)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE d public.billing_documents; pa record; v_rec jsonb; v_pending uuid; v_url text; v_due int; v_label text; v_reuse interval;
BEGIN
  SELECT * INTO d FROM public.billing_documents WHERE id = p_id;
  IF NOT FOUND OR NOT app.document_payable(d) THEN RETURN; END IF;
  v_rec := app.document_recurring(d);
  v_due := app.document_due_now(d);
  IF v_rec IS NULL AND v_due <= 0 THEN RETURN; END IF;
  v_label := initcap(d.kind) || ' ' || d.number || CASE WHEN v_due < d.total THEN ' (part payment)' ELSE '' END;
  SELECT * INTO pa FROM public.payment_accounts a
  WHERE a.sub_account_id = d.sub_account_id AND (v_rec IS NULL OR a.provider IN ('razorpay', 'stripe') OR (a.provider = 'paypal' AND a.has_webhook_secret))
    -- INR-only gateways can't take another currency.
    AND (d.currency = 'INR' OR a.provider NOT IN ('payu', 'instamojo'))
    AND app.gateway_takes(a.provider, d.currency)
  ORDER BY array_position(ARRAY['razorpay', 'stripe', 'payu', 'cashfree', 'instamojo', 'paypal'], a.provider) LIMIT 1;
  IF NOT FOUND THEN RETURN; END IF;
  -- A PayPal subscription's approval page lapses after three hours (a one-time order's is made again: orderFallback).
  v_reuse := CASE WHEN pa.provider = 'paypal' THEN interval '2 hours' ELSE interval '7 days' END;
  IF v_rec IS NULL THEN
    SELECT x.id, x.checkout_url INTO v_pending, v_url FROM public.orders x
    WHERE x.document_id = d.id AND x.status = 'pending' AND x.amount = v_due AND x.currency = d.currency AND x.provider = pa.provider AND x.checkout_url IS NOT NULL
      AND x.subscription_id IS NULL AND x.created_at > now() - interval '7 days'
    ORDER BY x.created_at DESC LIMIT 1;
  ELSE
    SELECT s.id, s.checkout_url INTO v_pending, v_url FROM public.subscriptions s
    WHERE s.document_id = d.id AND s.status = 'pending' AND s.paid_count = 0 AND s.amount = (v_rec ->> 'amount')::int
      AND s.currency = d.currency AND s.provider = pa.provider AND s.checkout_url IS NOT NULL AND s.created_at > now() - v_reuse
    ORDER BY s.created_at DESC LIMIT 1;
  END IF;
  RETURN QUERY SELECT d.id, d.sub_account_id, v_label, CASE WHEN v_rec IS NULL THEN v_due ELSE d.total END, d.currency,
    jsonb_build_object('name', coalesce(nullif(d.client ->> 'name', ''), nullif(d.client ->> 'companyName', ''), 'Client'),
      'email', coalesce(nullif(d.client ->> 'email', ''), (SELECT c.email FROM public.contacts c WHERE c.id = d.contact_id), ''),
      'phone', coalesce(nullif(d.client ->> 'phone', ''), (SELECT c.phone FROM public.contacts c WHERE c.id = d.contact_id), '')),
    pa.provider, pa.public_key, pa.encrypted_secret, v_pending, v_url, v_rec;
END; $function$;
--> statement-breakpoint

-- PayPal makes the buyer approve a changed plan again, so plan changes aren't offered for its subscriptions.
CREATE OR REPLACE FUNCTION app.plan_change_problem(p_id uuid)
 RETURNS text
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  SELECT CASE
    WHEN s.id IS NULL THEN 'subscription not found'
    WHEN s.billing <> 'subscription' THEN 'instalment plans can''t change plan'
    WHEN s.provider = 'paypal' THEN 'PayPal subscriptions can''t change plan here: the buyer has to approve a new one'
    WHEN s.status <> 'active' OR s.provider_subscription_id IS NULL THEN 'only an active subscription can change plan'
    WHEN s.paid_count = 0 AND s.trial_ends_at IS NOT NULL THEN 'the plan can be changed after the free trial'
    WHEN s.cancel_at_period_end OR s.cancel_requested_at IS NOT NULL THEN 'this subscription is being cancelled'
    WHEN s.change_requested_at IS NOT NULL THEN CASE WHEN s.change_confirmed_at IS NOT NULL
      THEN 'a plan change is already scheduled for the next renewal' ELSE 'a plan change is already on its way' END
    WHEN s.paused_at IS NOT NULL OR s.pause_action = 'pause' THEN 'this subscription is paused: resume it first'
    END
  FROM (SELECT 1) one LEFT JOIN public.subscriptions s ON s.id = p_id;
$function$;
--> statement-breakpoint

-- A subscription PayPal reports as cancelled (by our own cancellation, the buyer in their PayPal account, or the seller).
-- PayPal can't cancel "at the end of the period": it stops at once. What was paid for stays until the paid period ends
-- (app.end_paypal_cancelled); a cancellation asked for "now", or one that's unpaid, ends here.
CREATE FUNCTION app.paypal_subscription_cancelled(p_id uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE s record;
BEGIN
  SELECT * INTO s FROM public.subscriptions WHERE id = p_id AND provider = 'paypal' FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF s.status IN ('cancelled', 'completed') THEN RETURN s.status; END IF;
  IF s.status = 'active' AND coalesce(s.current_period_end, now()) > now()
     AND NOT (s.cancel_mode IS NOT DISTINCT FROM 'now' AND s.cancel_requested_at IS NOT NULL) THEN
    -- Our own request notes it itself (app.subscription_cancel_result).
    IF NOT s.cancel_at_period_end AND s.cancel_requested_at IS NULL THEN
      UPDATE public.subscriptions SET cancel_at_period_end = true WHERE id = s.id;
      PERFORM app.subscription_note(s.id, 'Subscription for "' || s.product_name || '" cancelled at PayPal: set to end on '
        || to_char(s.current_period_end, 'DD Mon YYYY'));
    END IF;
    RETURN 'period_end';
  END IF;
  PERFORM app.set_subscription_state(s.id, 'cancelled', NULL, NULL);
  RETURN 'cancelled';
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.paypal_subscription_cancelled(uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.paypal_subscription_cancelled(uuid) TO app_service;
--> statement-breakpoint

-- The jobs tick: ends PayPal subscriptions that were cancelled and whose paid period is over. Returns how many.
CREATE FUNCTION app.end_paypal_cancelled(p_limit int DEFAULT 100) RETURNS int
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_id uuid; n int := 0;
BEGIN
  FOR v_id IN
    SELECT s.id FROM public.subscriptions s
    WHERE s.provider = 'paypal' AND s.cancel_at_period_end AND s.status IN ('active', 'past_due')
      AND coalesce(s.current_period_end, '-infinity'::timestamptz) <= now()
    ORDER BY s.current_period_end LIMIT least(greatest(coalesce(p_limit, 100), 1), 500) FOR UPDATE SKIP LOCKED
  LOOP
    PERFORM app.set_subscription_state(v_id, 'cancelled', NULL, NULL);
    n := n + 1;
  END LOOP;
  RETURN n;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.end_paypal_cancelled(int) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.end_paypal_cancelled(int) TO app_service;
