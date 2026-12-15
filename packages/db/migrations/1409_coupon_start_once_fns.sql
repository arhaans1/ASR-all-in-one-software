-- Coupons: a start date and once per customer (docs/PAYMENTS.md "Coupons"). A coupon with `starts_at` works from
-- then ("That code isn't active yet." before), and the checkout's coupon box ignores it until then. A coupon with
-- `once_per_customer` takes one paid order per buyer email: checked before the provider is asked (startCheckout, with
-- app.coupon_used_by) and again when the order is recorded.

-- Whether this buyer (by email, any case) already has a paid order with this coupon, when the coupon is once per
-- customer. False for no coupon, no email or a coupon without the limit. Checkout start only (withService).
CREATE FUNCTION app.coupon_used_by(p_coupon_id uuid, p_email text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(p_coupon_id IS NOT NULL AND nullif(trim(coalesce(p_email, '')), '') IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.coupons c
    JOIN public.orders o ON o.coupon_id = c.id AND o.status = 'paid' AND lower(o.customer ->> 'email') = lower(trim(p_email))
    WHERE c.id = p_coupon_id AND c.once_per_customer), false);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.coupon_used_by(uuid, text) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.coupon_used_by(uuid, text) TO app_service;
--> statement-breakpoint

-- 0867's price_checkout: a coupon that hasn't started yet is refused.
CREATE OR REPLACE FUNCTION app.price_checkout(p_product_id uuid, p_bump boolean, p_coupon text, p_quantity int DEFAULT 1)
RETURNS TABLE (subtotal int, bump_product_id uuid, bump_amount int, discount int, amount int, currency text,
  coupon_id uuid, coupon_code text, coupon_error text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  p record;
  b record;
  c record;
  v_main int;
  v_bump int := 0;
  v_bump_id uuid;
  v_coupon_id uuid;
  v_coupon_code text;
  v_sub int;
  v_base int;
  v_disc int := 0;
  v_err text;
  v_code text := nullif(trim(coalesce(p_coupon, '')), '');
  v_total int;
  v_all boolean;
BEGIN
  SELECT * INTO p FROM public.products pr WHERE pr.id = p_product_id AND pr.status = 'active';
  IF NOT FOUND THEN RAISE EXCEPTION 'product not available' USING ERRCODE = 'P0002'; END IF;
  IF p_quantity IS NULL OR p_quantity < 1 OR p_quantity > coalesce(p.quantity_max, 1) THEN
    RAISE EXCEPTION 'that quantity isn''t available' USING ERRCODE = '22023';
  END IF;
  v_main := p.amount * p_quantity;
  IF p_bump AND p.bump_product_id IS NOT NULL THEN
    SELECT * INTO b FROM public.products pr
    WHERE pr.id = p.bump_product_id AND pr.status = 'active' AND pr.currency = p.currency AND pr.provider = p.provider;
    IF FOUND THEN v_bump := b.amount; v_bump_id := b.id; END IF;
  END IF;
  v_sub := v_main + v_bump;

  IF v_code IS NOT NULL THEN
    SELECT * INTO c FROM public.coupons cp WHERE cp.sub_account_id = p.sub_account_id AND lower(cp.code) = lower(left(v_code, 30));
    IF FOUND THEN
      v_all := cardinality(c.product_ids) = 0;
      v_base := CASE WHEN v_all OR p.id = ANY (c.product_ids) THEN v_main ELSE 0 END
        + CASE WHEN v_bump_id IS NOT NULL AND (v_all OR v_bump_id = ANY (c.product_ids)) THEN v_bump ELSE 0 END;
    END IF;
    IF NOT FOUND OR c.status <> 'active' THEN v_err := 'That code isn''t valid.';
    ELSIF c.starts_at IS NOT NULL AND c.starts_at > now() THEN v_err := 'That code isn''t active yet.';
    ELSIF c.expires_at IS NOT NULL AND c.expires_at <= now() THEN v_err := 'That code has expired.';
    ELSIF v_base = 0 AND p.bump_product_id IS NOT NULL AND v_bump_id IS NULL AND p.bump_product_id = ANY (c.product_ids) THEN
      v_err := 'That code is for the add-on: tick it to use the code.';
    ELSIF v_base = 0 THEN v_err := 'That code doesn''t apply to this product.';
    ELSIF c.kind = 'fixed' AND c.currency <> p.currency THEN v_err := 'That code doesn''t apply to this product.';
    ELSIF c.max_redemptions IS NOT NULL
      AND (SELECT count(*) FROM public.orders o WHERE o.coupon_id = c.id AND o.status = 'paid') >= c.max_redemptions THEN
      v_err := 'That code has been used up.';
    ELSE
      v_disc := CASE WHEN c.kind = 'percent' THEN round(v_base * c.value / 100.0)::int ELSE least(c.value, v_base) END;
      IF v_sub - v_disc > 0 AND v_sub - v_disc < 100 THEN v_err := 'That code can''t be used on this order.'; v_disc := 0;
      ELSE v_coupon_id := c.id; v_coupon_code := c.code; END IF;
    END IF;
  END IF;

  SELECT coalesce(sum((l ->> 'gross')::int), v_sub - v_disc)::int INTO v_total
  FROM jsonb_array_elements(app.checkout_tax_lines(p.id, v_bump_id, v_bump, v_sub, v_disc, app.coupon_main_discount(v_coupon_id, p.id, v_bump_id, v_disc))) l;
  RETURN QUERY SELECT v_sub, v_bump_id, v_bump, v_disc, v_total, p.currency::text, v_coupon_id, v_coupon_code, v_err;
END; $$;
--> statement-breakpoint

-- 0867's create_checkout_order: a once-per-customer coupon this buyer already used is refused.
CREATE OR REPLACE FUNCTION app.create_checkout_order(p_order_id uuid, p_product_id uuid, p_provider_ref text, p_customer jsonb,
  p_bump boolean, p_coupon text, p_amount int, p_quantity int DEFAULT 1)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  p record;
  q record;
  v_left int;
  v_lines jsonb;
BEGIN
  SELECT * INTO p FROM public.products WHERE id = p_product_id AND status = 'active';
  IF NOT FOUND THEN RAISE EXCEPTION 'product not available' USING ERRCODE = 'P0002'; END IF;
  IF pg_column_size(p_customer) > 2000 OR length(p_provider_ref) > 200 THEN RAISE EXCEPTION 'too large' USING ERRCODE = '22001'; END IF;
  v_left := app.product_left(p.id);
  IF coalesce(v_left, 1) <= 0 THEN RAISE EXCEPTION 'sorry, this is sold out' USING ERRCODE = '22023'; END IF;
  IF v_left IS NOT NULL AND v_left < coalesce(p_quantity, 1) THEN RAISE EXCEPTION 'sorry, only % left', v_left USING ERRCODE = '22023'; END IF;
  SELECT * INTO q FROM app.price_checkout(p_product_id, p_bump, p_coupon, p_quantity);
  IF q.coupon_error IS NOT NULL THEN RAISE EXCEPTION '%', q.coupon_error USING ERRCODE = '22023'; END IF;
  IF app.coupon_used_by(q.coupon_id, p_customer ->> 'email') THEN
    RAISE EXCEPTION 'you''ve already used that code' USING ERRCODE = '22023';
  END IF;
  IF q.bump_product_id IS NOT NULL AND coalesce(app.product_left(q.bump_product_id), 1) <= 0 THEN
    RAISE EXCEPTION 'sorry, the add-on is sold out' USING ERRCODE = '22023';
  END IF;
  IF q.amount <> p_amount THEN RAISE EXCEPTION 'the price changed, please try again' USING ERRCODE = '22023'; END IF;
  v_lines := app.checkout_tax_lines(p.id, q.bump_product_id, q.bump_amount, q.subtotal, q.discount, app.coupon_main_discount(q.coupon_id, p.id, q.bump_product_id, q.discount));
  IF p_quantity > 1 AND jsonb_array_length(v_lines) > 0 THEN
    v_lines := jsonb_set(v_lines, '{0,name}', to_jsonb(left(p.name, 230) || ' × ' || p_quantity));
  END IF;
  INSERT INTO public.orders (id, agency_id, sub_account_id, product_id, product_name, amount, currency, provider, provider_ref, customer,
    subtotal, discount, coupon_id, coupon_code, bump_product_id, bump_amount, tax_amount, tax_lines, quantity)
  VALUES (p_order_id, p.agency_id, p.sub_account_id, p.id, p.name, q.amount, p.currency, p.provider, p_provider_ref,
    jsonb_build_object('name', left(p_customer ->> 'name', 120), 'email', lower(left(p_customer ->> 'email', 200)), 'phone', left(p_customer ->> 'phone', 40)),
    q.subtotal, q.discount, q.coupon_id, q.coupon_code, q.bump_product_id, q.bump_amount,
    q.amount - (q.subtotal - q.discount), v_lines, p_quantity);
END; $$;
--> statement-breakpoint

-- 0433's get_checkout_extras: the coupon box ignores coupons that haven't started.
CREATE OR REPLACE FUNCTION app.get_checkout_extras(p_product_id uuid)
RETURNS TABLE (bump_product_id uuid, bump_name text, bump_amount int, bump_headline text, bump_description text, has_coupons boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT b.id, b.name, b.amount, p.bump_headline, coalesce(p.bump_description, b.description),
    EXISTS (SELECT 1 FROM public.coupons c WHERE c.sub_account_id = p.sub_account_id AND c.status = 'active'
            AND (c.expires_at IS NULL OR c.expires_at > now())
            AND (c.starts_at IS NULL OR c.starts_at <= now())
            AND (cardinality(c.product_ids) = 0 OR p.id = ANY (c.product_ids) OR (b.id IS NOT NULL AND b.id = ANY (c.product_ids))))
  FROM public.products p
  LEFT JOIN public.products b ON b.id = p.bump_product_id AND b.status = 'active' AND b.currency = p.currency AND b.provider = p.provider
    AND coalesce(app.product_left(b.id), 1) > 0
  WHERE p.id = p_product_id AND p.status = 'active';
$$;
