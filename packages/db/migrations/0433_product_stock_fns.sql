-- Limited stock / seats (docs/PAYMENTS.md "Limited stock", GHL product inventory): a product can be sold a set number
-- of times. Sold counts paid one-time orders of it (as the main product, an order bump or an upsell / downsell; refunded
-- orders free their place again) and subscriptions or instalment plans of it that were charged or started a free trial.
-- Once nothing is left, checkouts and new subscriptions are refused, the order bump isn't offered and an upsell or
-- downsell of it is skipped. Like coupon limits, it counts paid orders, so checkouts already started when the last one
-- sells still complete.

CREATE FUNCTION app.product_sold(p_product_id uuid) RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT (SELECT count(*) FROM public.orders o
          WHERE o.status = 'paid' AND o.subscription_id IS NULL AND (o.product_id = p_product_id OR o.bump_product_id = p_product_id))::int
       + (SELECT count(*) FROM public.subscriptions s
          WHERE s.product_id = p_product_id AND s.status <> 'pending' AND (s.paid_count > 0 OR s.trial_ends_at IS NOT NULL))::int;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.product_sold(uuid) FROM public, anon, authenticated;
--> statement-breakpoint

-- How many are left (null: no limit). Can be below 0 when a busy launch went over.
CREATE FUNCTION app.product_left(p_product_id uuid) RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p.stock_limit - app.product_sold(p.id) FROM public.products p WHERE p.id = p_product_id AND p.stock_limit IS NOT NULL;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.product_left(uuid) FROM public, anon, authenticated;
--> statement-breakpoint

-- For the checkout page and the server before it starts a payment (withService).
CREATE FUNCTION app.product_stock(p_product_id uuid) RETURNS TABLE (stock_limit int, sold int, left_count int, show_left boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p.stock_limit, app.product_sold(p.id), greatest(p.stock_limit - app.product_sold(p.id), 0), p.show_stock_left
  FROM public.products p WHERE p.id = p_product_id AND p.stock_limit IS NOT NULL;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.product_stock(uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.product_stock(uuid) TO app_service;
--> statement-breakpoint

-- 0309's create_checkout_order, refusing a sold-out product or order bump.
CREATE OR REPLACE FUNCTION app.create_checkout_order(p_order_id uuid, p_product_id uuid, p_provider_ref text, p_customer jsonb,
  p_bump boolean, p_coupon text, p_amount int)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  p record;
  q record;
BEGIN
  SELECT * INTO p FROM public.products WHERE id = p_product_id AND status = 'active';
  IF NOT FOUND THEN RAISE EXCEPTION 'product not available' USING ERRCODE = 'P0002'; END IF;
  IF pg_column_size(p_customer) > 2000 OR length(p_provider_ref) > 200 THEN RAISE EXCEPTION 'too large' USING ERRCODE = '22001'; END IF;
  IF coalesce(app.product_left(p.id), 1) <= 0 THEN RAISE EXCEPTION 'sorry, this is sold out' USING ERRCODE = '22023'; END IF;
  SELECT * INTO q FROM app.price_checkout(p_product_id, p_bump, p_coupon);
  IF q.coupon_error IS NOT NULL THEN RAISE EXCEPTION '%', q.coupon_error USING ERRCODE = '22023'; END IF;
  IF q.bump_product_id IS NOT NULL AND coalesce(app.product_left(q.bump_product_id), 1) <= 0 THEN
    RAISE EXCEPTION 'sorry, the add-on is sold out' USING ERRCODE = '22023';
  END IF;
  IF q.amount <> p_amount THEN RAISE EXCEPTION 'the price changed, please try again' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.orders (id, agency_id, sub_account_id, product_id, product_name, amount, currency, provider, provider_ref, customer,
    subtotal, discount, coupon_id, coupon_code, bump_product_id, bump_amount, tax_amount, tax_lines)
  VALUES (p_order_id, p.agency_id, p.sub_account_id, p.id, p.name, q.amount, p.currency, p.provider, p_provider_ref,
    jsonb_build_object('name', left(p_customer ->> 'name', 120), 'email', lower(left(p_customer ->> 'email', 200)), 'phone', left(p_customer ->> 'phone', 40)),
    q.subtotal, q.discount, q.coupon_id, q.coupon_code, q.bump_product_id, q.bump_amount,
    q.amount - (q.subtotal - q.discount),
    app.checkout_tax_lines(p.id, q.bump_product_id, q.bump_amount, q.subtotal, q.discount, app.coupon_main_discount(q.coupon_id, p.id, q.bump_product_id, q.discount)));
END; $$;
--> statement-breakpoint

-- 0309's get_checkout_extras: a sold-out order bump isn't offered.
CREATE OR REPLACE FUNCTION app.get_checkout_extras(p_product_id uuid)
RETURNS TABLE (bump_product_id uuid, bump_name text, bump_amount int, bump_headline text, bump_description text, has_coupons boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT b.id, b.name, b.amount, p.bump_headline, coalesce(p.bump_description, b.description),
    EXISTS (SELECT 1 FROM public.coupons c WHERE c.sub_account_id = p.sub_account_id AND c.status = 'active'
            AND (c.expires_at IS NULL OR c.expires_at > now())
            AND (cardinality(c.product_ids) = 0 OR p.id = ANY (c.product_ids) OR (b.id IS NOT NULL AND b.id = ANY (c.product_ids))))
  FROM public.products p
  LEFT JOIN public.products b ON b.id = p.bump_product_id AND b.status = 'active' AND b.currency = p.currency AND b.provider = p.provider
    AND coalesce(app.product_left(b.id), 1) > 0
  WHERE p.id = p_product_id AND p.status = 'active';
$$;
--> statement-breakpoint

-- 0130's create_subscription_checkout, refusing a sold-out plan.
CREATE OR REPLACE FUNCTION app.create_subscription_checkout(p_id uuid, p_product_id uuid, p_provider_ref text, p_provider_subscription_id text,
  p_customer jsonb, p_amount int)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE p record; v_charge int;
BEGIN
  SELECT * INTO p FROM public.products WHERE id = p_product_id AND status = 'active' AND billing <> 'one_time';
  IF NOT FOUND THEN RAISE EXCEPTION 'product not available' USING ERRCODE = 'P0002'; END IF;
  IF pg_column_size(p_customer) > 2000 OR length(p_provider_ref) > 200 OR length(p_provider_subscription_id) > 200 THEN
    RAISE EXCEPTION 'too large' USING ERRCODE = '22001';
  END IF;
  IF coalesce(app.product_left(p.id), 1) <= 0 THEN RAISE EXCEPTION 'sorry, this is sold out' USING ERRCODE = '22023'; END IF;
  SELECT g.charge INTO v_charge FROM app.product_gst(p.id) g;
  IF coalesce(v_charge, p.amount) <> p_amount THEN RAISE EXCEPTION 'the price changed, please try again' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.subscriptions (id, agency_id, sub_account_id, product_id, product_name, provider, provider_ref, provider_subscription_id,
    billing, amount, currency, interval, interval_count, total_count, end_revokes_access, customer)
  VALUES (p_id, p.agency_id, p.sub_account_id, p.id, p.name, p.provider, p_provider_ref, p_provider_subscription_id,
    p.billing, p_amount, p.currency, p.billing_interval, p.billing_interval_count,
    CASE WHEN p.billing = 'instalments' THEN p.instalment_count END, p.end_revokes_access,
    jsonb_build_object('name', left(p_customer ->> 'name', 120), 'email', lower(left(p_customer ->> 'email', 200)), 'phone', left(p_customer ->> 'phone', 40)));
END; $$;
--> statement-breakpoint
-- 0174's get_offer: an upsell or downsell that's sold out is skipped.
CREATE OR REPLACE FUNCTION app.get_offer(p_parent uuid, p_step text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE par record; p record; o record; q record; x record; v_id uuid; v_headline text; v_description text;
BEGIN
  IF p_step NOT IN ('upsell', 'downsell') THEN RETURN NULL; END IF;
  SELECT * INTO par FROM public.orders WHERE id = p_parent AND status IN ('paid', 'refunded') AND parent_order_id IS NULL AND subscription_id IS NULL;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO p FROM public.products WHERE id = par.product_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF p_step = 'upsell' THEN
    v_id := p.upsell_product_id; v_headline := p.upsell_headline; v_description := p.upsell_description;
  ELSE
    v_id := p.downsell_product_id; v_headline := p.downsell_headline; v_description := p.downsell_description;
  END IF;
  IF v_id IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO o FROM public.products WHERE id = v_id AND sub_account_id = par.sub_account_id AND status = 'active'
    AND billing = 'one_time' AND currency = par.currency AND provider = par.provider
    -- Sold out: skipped, unless this buyer already has an order for it.
    AND (coalesce(app.product_left(id), 1) > 0
         OR EXISTS (SELECT 1 FROM public.orders eo WHERE eo.parent_order_id = par.id AND eo.offer_step = p_step));
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO q FROM app.price_checkout(o.id, false, NULL);
  SELECT id, status, checkout_url, provider_ref, created_at INTO x FROM public.orders WHERE parent_order_id = par.id AND offer_step = p_step;
  RETURN jsonb_build_object(
    'sub_account_id', par.sub_account_id,
    'business_name', (SELECT s.name FROM public.sub_accounts s WHERE s.id = par.sub_account_id),
    'branding', coalesce((SELECT a.branding FROM public.agencies a WHERE a.id = par.agency_id), '{}'::jsonb),
    'step', p_step,
    'expired', coalesce(par.paid_at, par.created_at) < now() - interval '2 hours',
    'parent', jsonb_build_object('id', par.id, 'product_name', par.product_name, 'provider', par.provider, 'provider_ref', par.provider_ref,
      'customer', par.customer, 'has_downsell', p_step = 'upsell' AND p.downsell_product_id IS NOT NULL),
    'offer', jsonb_build_object('product_id', o.id, 'name', o.name, 'headline', v_headline, 'description', coalesce(v_description, o.description),
      'amount', q.amount, 'currency', o.currency),
    'existing', CASE WHEN x.id IS NULL THEN NULL ELSE jsonb_build_object('id', x.id, 'status', x.status, 'checkout_url', x.checkout_url,
      'provider_ref', x.provider_ref, 'created_at', x.created_at) END);
END; $$;
