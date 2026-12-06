-- Coupons tied to products discount only those products' lines (GHL-style): a coupon for the course takes its
-- percentage or amount off the course, not the order bump, and a coupon for the bump only off the bump (once ticked).
-- A coupon with no products still applies to the whole order. GST lines and invoices follow the same split.

-- The main product's share of a coupon's discount: NULL splits it across the lines by price (the coupon applies to
-- every line), the whole discount when only the main product qualifies, 0 when only the bump does.
CREATE FUNCTION app.coupon_main_discount(p_coupon_id uuid, p_product_id uuid, p_bump_id uuid, p_discount int)
RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE
    WHEN c.id IS NULL OR cardinality(c.product_ids) = 0 THEN NULL
    WHEN p_product_id = ANY (c.product_ids) AND p_bump_id IS NOT NULL AND p_bump_id = ANY (c.product_ids) THEN NULL
    WHEN p_product_id = ANY (c.product_ids) THEN p_discount
    ELSE 0
  END
  FROM (SELECT 1) one LEFT JOIN public.coupons c ON c.id = p_coupon_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.coupon_main_discount(uuid, uuid, uuid, int) FROM public;
--> statement-breakpoint

-- GST lines of a checkout, now with the main product's share of the discount given (NULL: split by price, as before).
DROP FUNCTION app.checkout_tax_lines(uuid, uuid, int, int, int);
--> statement-breakpoint
CREATE FUNCTION app.checkout_tax_lines(p_product_id uuid, p_bump_id uuid, p_bump_amount int, p_subtotal int, p_discount int, p_discount_main int DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  p record;
  b record;
  tp record;
  v_rate int := NULL;
  v_lines jsonb := '[]'::jsonb;
  v_disc_main int;
  v_net int;
  v_r int;
BEGIN
  SELECT * INTO p FROM public.products WHERE id = p_product_id;
  IF NOT FOUND THEN RETURN v_lines; END IF;
  SELECT * INTO tp FROM public.tax_profiles WHERE sub_account_id = p.sub_account_id;
  IF FOUND AND tp.gstin IS NOT NULL THEN v_rate := tp.gst_rate; END IF;
  v_disc_main := coalesce(p_discount_main, CASE WHEN p_subtotal > 0 THEN round(p_discount::numeric * (p_subtotal - p_bump_amount) / p_subtotal)::int ELSE 0 END);

  v_net := p_subtotal - p_bump_amount - v_disc_main;
  v_r := CASE WHEN v_rate IS NOT NULL AND p.gst_applicable AND p.currency = 'INR' THEN v_rate ELSE 0 END;
  v_lines := v_lines || jsonb_build_object('productId', p.id, 'name', p.name, 'hsnSac', coalesce(p.hsn_sac, tp.hsn_sac), 'rate', v_r,
    'gross', v_net + CASE WHEN v_r > 0 AND NOT p.gst_inclusive THEN round(v_net * v_r / 100.0)::int ELSE 0 END);

  IF p_bump_id IS NOT NULL AND p_bump_amount > 0 THEN
    SELECT * INTO b FROM public.products WHERE id = p_bump_id;
    IF FOUND THEN
      v_net := p_bump_amount - (p_discount - v_disc_main);
      v_r := CASE WHEN v_rate IS NOT NULL AND b.gst_applicable AND b.currency = 'INR' THEN v_rate ELSE 0 END;
      v_lines := v_lines || jsonb_build_object('productId', b.id, 'name', b.name, 'hsnSac', coalesce(b.hsn_sac, tp.hsn_sac), 'rate', v_r,
        'gross', v_net + CASE WHEN v_r > 0 AND NOT b.gst_inclusive THEN round(v_net * v_r / 100.0)::int ELSE 0 END);
    END IF;
  END IF;
  RETURN v_lines;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.checkout_tax_lines(uuid, uuid, int, int, int, int) FROM public;
--> statement-breakpoint

-- The price of a checkout: product + bump (if ticked), less the coupon on the lines it applies to, plus GST on
-- exclusive prices. A coupon tied to products works when the product, or the ticked bump, is one of them.
CREATE OR REPLACE FUNCTION app.price_checkout(p_product_id uuid, p_bump boolean, p_coupon text)
RETURNS TABLE (subtotal int, bump_product_id uuid, bump_amount int, discount int, amount int, currency text,
  coupon_id uuid, coupon_code text, coupon_error text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  p record;
  b record;
  c record;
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
  IF p_bump AND p.bump_product_id IS NOT NULL THEN
    SELECT * INTO b FROM public.products pr
    WHERE pr.id = p.bump_product_id AND pr.status = 'active' AND pr.currency = p.currency AND pr.provider = p.provider;
    IF FOUND THEN v_bump := b.amount; v_bump_id := b.id; END IF;
  END IF;
  v_sub := p.amount + v_bump;

  IF v_code IS NOT NULL THEN
    SELECT * INTO c FROM public.coupons cp WHERE cp.sub_account_id = p.sub_account_id AND lower(cp.code) = lower(left(v_code, 30));
    IF FOUND THEN
      v_all := cardinality(c.product_ids) = 0;
      -- What the coupon applies to: the whole order, or only its products' lines.
      v_base := CASE WHEN v_all OR p.id = ANY (c.product_ids) THEN p.amount ELSE 0 END
        + CASE WHEN v_bump_id IS NOT NULL AND (v_all OR v_bump_id = ANY (c.product_ids)) THEN v_bump ELSE 0 END;
    END IF;
    IF NOT FOUND OR c.status <> 'active' THEN v_err := 'That code isn''t valid.';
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
      -- Providers need something to charge: a coupon can't take the order below 1 (₹1, $1…).
      IF v_sub - v_disc < 100 THEN v_err := 'That code can''t be used on this order.'; v_disc := 0;
      ELSE v_coupon_id := c.id; v_coupon_code := c.code; END IF;
    END IF;
  END IF;

  SELECT coalesce(sum((l ->> 'gross')::int), v_sub - v_disc)::int INTO v_total
  FROM jsonb_array_elements(app.checkout_tax_lines(p.id, v_bump_id, v_bump, v_sub, v_disc, app.coupon_main_discount(v_coupon_id, p.id, v_bump_id, v_disc))) l;
  RETURN QUERY SELECT v_sub, v_bump_id, v_bump, v_disc, v_total, p.currency::text, v_coupon_id, v_coupon_code, v_err;
END; $$;
--> statement-breakpoint

-- Records a checkout with its bump, coupon and GST lines (for the invoice), the discount on the lines it applies to.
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
  SELECT * INTO q FROM app.price_checkout(p_product_id, p_bump, p_coupon);
  IF q.coupon_error IS NOT NULL THEN RAISE EXCEPTION '%', q.coupon_error USING ERRCODE = '22023'; END IF;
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

-- The coupon box shows when an active coupon could apply to the product or to its order bump.
CREATE OR REPLACE FUNCTION app.get_checkout_extras(p_product_id uuid)
RETURNS TABLE (bump_product_id uuid, bump_name text, bump_amount int, bump_headline text, bump_description text, has_coupons boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT b.id, b.name, b.amount, p.bump_headline, coalesce(p.bump_description, b.description),
    EXISTS (SELECT 1 FROM public.coupons c WHERE c.sub_account_id = p.sub_account_id AND c.status = 'active'
            AND (c.expires_at IS NULL OR c.expires_at > now())
            AND (cardinality(c.product_ids) = 0 OR p.id = ANY (c.product_ids) OR (b.id IS NOT NULL AND b.id = ANY (c.product_ids))))
  FROM public.products p
  LEFT JOIN public.products b ON b.id = p.bump_product_id AND b.status = 'active' AND b.currency = p.currency AND b.provider = p.provider
  WHERE p.id = p_product_id AND p.status = 'active';
$$;
