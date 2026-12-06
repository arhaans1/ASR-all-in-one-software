-- 100%-off coupons (docs/PAYMENTS.md "Coupons"): a coupon may take the whole order off, and the free order is completed
-- without a payment provider. Free orders get no GST invoice (there's no taxable amount).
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
      -- Providers need something to charge: a coupon can't leave less than 1 (₹1, $1…) to pay. Taking the whole
      -- order off (a 100% coupon, or an amount that covers it) makes it free: it's completed without a provider.
      IF v_sub - v_disc > 0 AND v_sub - v_disc < 100 THEN v_err := 'That code can''t be used on this order.'; v_disc := 0;
      ELSE v_coupon_id := c.id; v_coupon_code := c.code; END IF;
    END IF;
  END IF;

  SELECT coalesce(sum((l ->> 'gross')::int), v_sub - v_disc)::int INTO v_total
  FROM jsonb_array_elements(app.checkout_tax_lines(p.id, v_bump_id, v_bump, v_sub, v_disc, app.coupon_main_discount(v_coupon_id, p.id, v_bump_id, v_disc))) l;
  RETURN QUERY SELECT v_sub, v_bump_id, v_bump, v_disc, v_total, p.currency::text, v_coupon_id, v_coupon_code, v_err;
END; $$;
--> statement-breakpoint

-- Server (startCheckout, right after create_checkout_order): completes a free order. Only a pending order of 0 made
-- for this (its provider reference is free_<order id>) can be completed; it then runs everything a paid order does.
CREATE FUNCTION app.complete_free_order(p_order_id uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE o record;
BEGIN
  SELECT id, sub_account_id, provider, provider_ref, amount, status INTO o FROM public.orders WHERE id = p_order_id;
  IF NOT FOUND OR o.amount <> 0 OR o.provider_ref <> 'free_' || o.id::text THEN RETURN NULL; END IF;
  RETURN app.mark_order_paid(o.sub_account_id, o.provider, o.provider_ref, 'free');
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.complete_free_order(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.complete_free_order(uuid) TO app_service;
--> statement-breakpoint

-- No invoice for a free order (replaces 0258's version).
CREATE OR REPLACE FUNCTION app.on_order_paid_invoice() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.document_id IS NOT NULL OR NEW.amount <= 0 THEN RETURN NULL; END IF;
  BEGIN
    PERFORM app.issue_invoice(NEW.id);
  EXCEPTION WHEN others THEN
    RAISE WARNING 'invoice for order % not issued: %', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END; $$;
--> statement-breakpoint

-- Payments → Orders → "Issue invoice" does nothing for a free order (replaces 0130's version).
CREATE OR REPLACE FUNCTION app.request_invoice(p_order_id uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_sub uuid; v_amount int;
BEGIN
  SELECT sub_account_id, amount INTO v_sub, v_amount FROM public.orders WHERE id = p_order_id;
  IF v_sub IS NULL OR NOT app.can(v_sub, 'payments.manage') THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF v_amount <= 0 THEN RETURN NULL; END IF;
  RETURN app.issue_invoice(p_order_id, true);
END; $$;
