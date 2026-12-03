-- Order bumps and coupons (docs/PAYMENTS.md). Prices are always worked out here, from the
-- products and coupons in the database; the browser only says "bump: yes/no" and a code.

-- Coupons: payments users read them, people with payments.manage write them.
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.coupons FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE ON public.coupons FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.coupons ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.coupons FROM anon;
--> statement-breakpoint
CREATE POLICY coupons_select ON public.coupons FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'payments'));
--> statement-breakpoint
CREATE POLICY coupons_insert ON public.coupons FOR INSERT TO authenticated WITH CHECK (app.can(sub_account_id, 'payments.manage'));
--> statement-breakpoint
CREATE POLICY coupons_update ON public.coupons FOR UPDATE TO authenticated
  USING (app.can(sub_account_id, 'payments.manage')) WITH CHECK (app.can(sub_account_id, 'payments.manage'));
--> statement-breakpoint

-- A product's bump must be another active product with the same currency and provider, and can't
-- itself sell a client plan (that runs its own onboarding).
CREATE FUNCTION app.check_product_bump() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE b record;
BEGIN
  IF NEW.bump_product_id IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO b FROM public.products WHERE id = NEW.bump_product_id AND sub_account_id = NEW.sub_account_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'pick one of your products as the order bump' USING ERRCODE = '22023'; END IF;
  IF b.currency <> NEW.currency OR b.provider <> NEW.provider THEN
    RAISE EXCEPTION 'the order bump must use the same currency and payment provider' USING ERRCODE = '22023';
  END IF;
  IF b.saas_plan_id IS NOT NULL THEN RAISE EXCEPTION 'a product that sells a client plan can''t be an order bump' USING ERRCODE = '22023'; END IF;
  IF b.bump_product_id IS NOT NULL AND b.bump_product_id = NEW.id THEN
    RAISE EXCEPTION 'two products can''t be each other''s order bump' USING ERRCODE = '22023';
  END IF;
  NEW.bump_headline := left(nullif(trim(NEW.bump_headline), ''), 200);
  NEW.bump_description := left(nullif(trim(NEW.bump_description), ''), 1000);
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.check_product_bump() FROM public;
--> statement-breakpoint
CREATE TRIGGER check_bump BEFORE INSERT OR UPDATE OF bump_product_id, bump_headline, bump_description, currency, provider ON public.products
  FOR EACH ROW EXECUTE FUNCTION app.check_product_bump();
--> statement-breakpoint

-- What the checkout page shows beside the product: the order bump (if it's on sale) and whether
-- a coupon box is worth showing.
CREATE FUNCTION app.get_checkout_extras(p_product_id uuid)
RETURNS TABLE (bump_product_id uuid, bump_name text, bump_amount int, bump_headline text, bump_description text, has_coupons boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT b.id, b.name, b.amount, p.bump_headline, coalesce(p.bump_description, b.description),
    EXISTS (SELECT 1 FROM public.coupons c WHERE c.sub_account_id = p.sub_account_id AND c.status = 'active'
            AND (c.expires_at IS NULL OR c.expires_at > now()) AND (cardinality(c.product_ids) = 0 OR p.id = ANY (c.product_ids)))
  FROM public.products p
  LEFT JOIN public.products b ON b.id = p.bump_product_id AND b.status = 'active' AND b.currency = p.currency AND b.provider = p.provider
  WHERE p.id = p_product_id AND p.status = 'active';
$$;
--> statement-breakpoint

-- The price of a checkout: product + bump (if ticked), less the coupon. A coupon that doesn't
-- apply comes back as coupon_error (and no discount), so the page can say why.
CREATE FUNCTION app.price_checkout(p_product_id uuid, p_bump boolean, p_coupon text)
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
  v_disc int := 0;
  v_err text;
  v_code text := nullif(trim(coalesce(p_coupon, '')), '');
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
    IF NOT FOUND OR c.status <> 'active' THEN v_err := 'That code isn''t valid.';
    ELSIF c.expires_at IS NOT NULL AND c.expires_at <= now() THEN v_err := 'That code has expired.';
    ELSIF cardinality(c.product_ids) > 0 AND NOT (p.id = ANY (c.product_ids)) THEN v_err := 'That code doesn''t apply to this product.';
    ELSIF c.kind = 'fixed' AND c.currency <> p.currency THEN v_err := 'That code doesn''t apply to this product.';
    ELSIF c.max_redemptions IS NOT NULL
      AND (SELECT count(*) FROM public.orders o WHERE o.coupon_id = c.id AND o.status = 'paid') >= c.max_redemptions THEN
      v_err := 'That code has been used up.';
    ELSE
      v_disc := CASE WHEN c.kind = 'percent' THEN round(v_sub * c.value / 100.0)::int ELSE least(c.value, v_sub) END;
      -- Providers need something to charge: a coupon can't take the order below 1 (₹1, $1…).
      IF v_sub - v_disc < 100 THEN v_err := 'That code can''t be used on this order.'; v_disc := 0;
      ELSE v_coupon_id := c.id; v_coupon_code := c.code; END IF;
    END IF;
  END IF;

  RETURN QUERY SELECT v_sub, v_bump_id, v_bump, v_disc, v_sub - v_disc, p.currency::text, v_coupon_id, v_coupon_code, v_err;
END; $$;
--> statement-breakpoint

-- Records a checkout with its bump and coupon. The amount sent to the provider must match the
-- price worked out now, so a change in between (product price, coupon used up) is caught.
CREATE FUNCTION app.create_checkout_order(p_order_id uuid, p_product_id uuid, p_provider_ref text, p_customer jsonb,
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
    subtotal, discount, coupon_id, coupon_code, bump_product_id, bump_amount)
  VALUES (p_order_id, p.agency_id, p.sub_account_id, p.id, p.name, q.amount, p.currency, p.provider, p_provider_ref,
    jsonb_build_object('name', left(p_customer ->> 'name', 120), 'email', lower(left(p_customer ->> 'email', 200)), 'phone', left(p_customer ->> 'phone', 40)),
    q.subtotal, q.discount, q.coupon_id, q.coupon_code, q.bump_product_id, q.bump_amount);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.get_checkout_extras(uuid), app.price_checkout(uuid, boolean, text),
  app.create_checkout_order(uuid, uuid, text, jsonb, boolean, text, int) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.get_checkout_extras(uuid), app.price_checkout(uuid, boolean, text),
  app.create_checkout_order(uuid, uuid, text, jsonb, boolean, text, int) TO app_service;
--> statement-breakpoint

-- Paid: the buyer also gets the bump product's tags, and the note lists the bump and coupon.
CREATE OR REPLACE FUNCTION app.mark_order_paid(p_sub_account_id uuid, p_provider text, p_provider_ref text, p_payment_id text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  o record;
  v_contact uuid;
  v_tags text[];
  v_bump_name text;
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
      || CASE WHEN v_bump_name IS NOT NULL THEN ' + order bump "' || v_bump_name || '"' ELSE '' END
      || CASE WHEN o.coupon_code IS NOT NULL THEN ' with coupon ' || o.coupon_code || ' (' || to_char(o.discount / 100.0, 'FM999999990.00') || ' off)' ELSE '' END
      || ' (' || initcap(o.provider) || ' ' || coalesce(p_payment_id, '') || ')');
  RETURN o.id;
END;
$$;
--> statement-breakpoint

-- Paid: the bump product's course and community too, and "Payment received" automations for it.
CREATE OR REPLACE FUNCTION app.on_order_paid() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE p record;
BEGIN
  IF NEW.status = 'paid' AND OLD.status <> 'paid' AND NEW.contact_id IS NOT NULL THEN
    SELECT pr.course_id, pr.community_id INTO p FROM public.products pr WHERE pr.id = NEW.product_id;
    IF p.course_id IS NOT NULL THEN PERFORM app.grant_course(p.course_id, NEW.contact_id, 'payment'); END IF;
    IF p.community_id IS NOT NULL THEN PERFORM app.grant_community(p.community_id, NEW.contact_id, 'payment'); END IF;
    PERFORM app.enroll_contact(NEW.sub_account_id, NEW.contact_id, 'order_paid', NEW.product_id::text, NULL);
    IF NEW.bump_product_id IS NOT NULL THEN
      SELECT pr.course_id, pr.community_id INTO p FROM public.products pr WHERE pr.id = NEW.bump_product_id;
      IF p.course_id IS NOT NULL THEN PERFORM app.grant_course(p.course_id, NEW.contact_id, 'payment'); END IF;
      IF p.community_id IS NOT NULL THEN PERFORM app.grant_community(p.community_id, NEW.contact_id, 'payment'); END IF;
      PERFORM app.enroll_contact(NEW.sub_account_id, NEW.contact_id, 'order_paid', NEW.bump_product_id::text, NULL);
    END IF;
  END IF;
  RETURN NULL;
END; $$;
