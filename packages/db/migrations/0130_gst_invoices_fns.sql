-- GST invoices (docs/PAYMENTS.md "GST invoices"). Client accounts fill in GSTIN, legal name and
-- address in Business profile; GST products add or include GST at checkout; the database issues a
-- numbered tax invoice (PREFIX/2026-27/0001) when an order turns paid.

-- Business profile: settings or payments users read it, people with settings.edit change it.
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.tax_profiles FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE ON public.tax_profiles FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.tax_profiles ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.tax_profiles FROM anon;
--> statement-breakpoint
CREATE POLICY tax_profiles_select ON public.tax_profiles FOR SELECT TO authenticated
  USING (app.can(sub_account_id, 'settings.view') OR app.has_module(sub_account_id, 'payments'));
--> statement-breakpoint
CREATE POLICY tax_profiles_insert ON public.tax_profiles FOR INSERT TO authenticated WITH CHECK (app.can(sub_account_id, 'settings.edit'));
--> statement-breakpoint
CREATE POLICY tax_profiles_update ON public.tax_profiles FOR UPDATE TO authenticated
  USING (app.can(sub_account_id, 'settings.edit')) WITH CHECK (app.can(sub_account_id, 'settings.edit'));
--> statement-breakpoint

-- Invoices: payments users read them; only the database writes them (app.issue_invoice).
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.invoices FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE ON public.invoices FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.invoices ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.invoices FROM anon;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON public.invoices FROM authenticated;
--> statement-breakpoint
CREATE POLICY invoices_select ON public.invoices FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'payments'));
--> statement-breakpoint

-- "2026-27" for a moment in India's financial year (April to March).
CREATE FUNCTION app.fy_label(p_at timestamptz) RETURNS text
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE WHEN extract(month FROM d) >= 4
    THEN extract(year FROM d)::int || '-' || lpad(((extract(year FROM d)::int + 1) % 100)::text, 2, '0')
    ELSE (extract(year FROM d)::int - 1) || '-' || lpad((extract(year FROM d)::int % 100)::text, 2, '0') END
  FROM (SELECT (p_at AT TIME ZONE 'Asia/Kolkata')::date AS d) x;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.fy_label(timestamptz) FROM public;
--> statement-breakpoint

-- What a checkout charges per product, GST included. GST applies to a product only when it's ticked,
-- the price is in INR and the account has a GSTIN; an exclusive price gets the rate added on top.
-- The coupon is shared across the product and the bump in proportion to their prices.
CREATE FUNCTION app.checkout_tax_lines(p_product_id uuid, p_bump_id uuid, p_bump_amount int, p_subtotal int, p_discount int)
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
  v_disc_main := CASE WHEN p_subtotal > 0 THEN round(p_discount::numeric * (p_subtotal - p_bump_amount) / p_subtotal)::int ELSE 0 END;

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
REVOKE ALL ON FUNCTION app.checkout_tax_lines(uuid, uuid, int, int, int) FROM public;
--> statement-breakpoint

-- The price of a checkout: product + bump (if ticked), less the coupon, plus GST on exclusive prices.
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
  v_disc int := 0;
  v_err text;
  v_code text := nullif(trim(coalesce(p_coupon, '')), '');
  v_total int;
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

  SELECT coalesce(sum((l ->> 'gross')::int), v_sub - v_disc)::int INTO v_total
  FROM jsonb_array_elements(app.checkout_tax_lines(p.id, v_bump_id, v_bump, v_sub, v_disc)) l;
  RETURN QUERY SELECT v_sub, v_bump_id, v_bump, v_disc, v_total, p.currency::text, v_coupon_id, v_coupon_code, v_err;
END; $$;
--> statement-breakpoint

-- Records a checkout with its bump, coupon and GST lines (for the invoice).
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
    q.amount - (q.subtotal - q.discount), app.checkout_tax_lines(p.id, q.bump_product_id, q.bump_amount, q.subtotal, q.discount));
END; $$;
--> statement-breakpoint

-- A product's GST at checkout: the rate (0 when it doesn't apply), whether the price includes it,
-- and what one charge comes to (subscriptions and instalments charge this every time).
CREATE FUNCTION app.product_gst(p_product_id uuid)
RETURNS TABLE (rate int, inclusive boolean, charge int, tax int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT (l ->> 'rate')::int, p.gst_inclusive, (l ->> 'gross')::int,
    CASE WHEN (l ->> 'rate')::int > 0 THEN (l ->> 'gross')::int - round((l ->> 'gross')::int * 100.0 / (100 + (l ->> 'rate')::int))::int ELSE 0 END
  FROM public.products p, jsonb_array_elements(app.checkout_tax_lines(p.id, NULL, 0, p.amount, 0)) l
  WHERE p.id = p_product_id;
$$;
--> statement-breakpoint

-- Subscriptions and instalments: the amount charged each time includes GST on exclusive prices.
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

-- Issues the GST invoice for a paid order, once. Needs the account's GSTIN, legal name and address,
-- an INR order and at least one GST product in it. Sales to buyers (B2C, no address asked) are
-- supplied in the seller's own state: CGST + SGST. The profile row is locked so numbers don't clash.
-- p_current (Issue invoice, for orders paid before the account had a GSTIN): products that have GST
-- on now are taxed at today's rate, inside what was paid.
CREATE FUNCTION app.issue_invoice(p_order_id uuid, p_current boolean DEFAULT false) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  o record;
  tp record;
  pr record;
  v_id uuid;
  v_lines jsonb;
  v_out jsonb := '[]'::jsonb;
  l jsonb;
  v_rate int;
  v_gross int;
  v_taxable int;
  v_tax int;
  v_cgst int;
  t_taxable int := 0;
  t_cgst int := 0;
  t_sgst int := 0;
  t_total int := 0;
  v_fy text;
  v_seq int;
  v_name text;
BEGIN
  SELECT * INTO o FROM public.orders WHERE id = p_order_id;
  IF NOT FOUND OR o.status <> 'paid' OR o.currency <> 'INR' THEN RETURN NULL; END IF;
  SELECT id INTO v_id FROM public.invoices WHERE order_id = o.id;
  IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  SELECT * INTO tp FROM public.tax_profiles WHERE sub_account_id = o.sub_account_id FOR UPDATE;
  IF NOT FOUND OR tp.gstin IS NULL OR nullif(trim(coalesce(tp.legal_name, '')), '') IS NULL OR nullif(trim(coalesce(tp.address, '')), '') IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT id INTO v_id FROM public.invoices WHERE order_id = o.id;
  IF v_id IS NOT NULL THEN RETURN v_id; END IF;

  v_lines := o.tax_lines;
  IF v_lines IS NULL OR jsonb_array_length(v_lines) = 0 THEN
    SELECT * INTO pr FROM public.products WHERE id = o.product_id;
    v_lines := jsonb_build_array(jsonb_build_object('productId', o.product_id, 'name', o.product_name,
      'hsnSac', CASE WHEN pr.id IS NOT NULL THEN pr.hsn_sac END,
      'rate', CASE WHEN pr.id IS NOT NULL AND pr.gst_applicable THEN tp.gst_rate ELSE 0 END, 'gross', o.amount));
  ELSIF p_current THEN
    SELECT jsonb_agg(CASE WHEN (x ->> 'rate')::int = 0 AND coalesce(g.gst_applicable, false) THEN jsonb_set(x, '{rate}', to_jsonb(tp.gst_rate)) ELSE x END)
    INTO v_lines
    FROM jsonb_array_elements(v_lines) x LEFT JOIN public.products g ON g.id = (x ->> 'productId')::uuid;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM jsonb_array_elements(v_lines) x WHERE (x ->> 'rate')::int > 0) THEN RETURN NULL; END IF;

  FOR l IN SELECT * FROM jsonb_array_elements(v_lines) LOOP
    v_rate := (l ->> 'rate')::int;
    v_gross := (l ->> 'gross')::int;
    v_taxable := CASE WHEN v_rate > 0 THEN round(v_gross * 100.0 / (100 + v_rate))::int ELSE v_gross END;
    v_tax := v_gross - v_taxable;
    v_cgst := v_tax / 2;
    v_out := v_out || jsonb_build_object('name', l ->> 'name', 'hsnSac', coalesce(l ->> 'hsnSac', tp.hsn_sac), 'rate', v_rate,
      'taxable', v_taxable, 'cgst', v_cgst, 'sgst', v_tax - v_cgst, 'igst', 0, 'total', v_gross);
    t_taxable := t_taxable + v_taxable;
    t_cgst := t_cgst + v_cgst;
    t_sgst := t_sgst + v_tax - v_cgst;
    t_total := t_total + v_gross;
  END LOOP;

  v_fy := app.fy_label(now());
  SELECT coalesce(max(i.seq), 0) + 1 INTO v_seq FROM public.invoices i WHERE i.sub_account_id = o.sub_account_id AND i.fy = v_fy;
  SELECT name INTO v_name FROM public.sub_accounts WHERE id = o.sub_account_id;
  INSERT INTO public.invoices (agency_id, sub_account_id, order_id, number, fy, seq, seller, buyer, place_of_supply, lines, currency,
    taxable, cgst, sgst, igst, total)
  VALUES (o.agency_id, o.sub_account_id, o.id, tp.invoice_prefix || '/' || v_fy || '/' || lpad(v_seq::text, 4, '0'), v_fy, v_seq,
    jsonb_build_object('legalName', tp.legal_name, 'gstin', tp.gstin, 'address', tp.address, 'stateCode', left(tp.gstin, 2), 'businessName', v_name),
    o.customer, left(tp.gstin, 2), v_out, o.currency, t_taxable, t_cgst, t_sgst, 0, t_total)
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.issue_invoice(uuid, boolean) FROM public;
--> statement-breakpoint

-- Every order that turns paid gets its invoice. A problem with the invoice never undoes the payment.
CREATE FUNCTION app.on_order_paid_invoice() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  BEGIN
    PERFORM app.issue_invoice(NEW.id);
  EXCEPTION WHEN others THEN
    RAISE WARNING 'invoice for order % not issued: %', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.on_order_paid_invoice() FROM public;
--> statement-breakpoint
CREATE TRIGGER issue_invoice AFTER UPDATE OF status ON public.orders
  FOR EACH ROW WHEN (NEW.status = 'paid' AND OLD.status = 'pending') EXECUTE FUNCTION app.on_order_paid_invoice();
--> statement-breakpoint

-- Payments → Orders → "Issue invoice": for orders paid before the profile was complete.
CREATE FUNCTION app.request_invoice(p_order_id uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_sub uuid;
BEGIN
  SELECT sub_account_id INTO v_sub FROM public.orders WHERE id = p_order_id;
  IF v_sub IS NULL OR NOT app.can(v_sub, 'payments.manage') THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  RETURN app.issue_invoice(p_order_id, true);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.request_invoice(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.request_invoice(uuid) TO authenticated;
--> statement-breakpoint

-- The buyer's copy (signed link from the thank-you page) and an order's invoice id.
CREATE FUNCTION app.get_invoice(p_id uuid)
RETURNS TABLE (id uuid, number text, issued_at timestamptz, seller jsonb, buyer jsonb, place_of_supply text, lines jsonb, currency text,
  taxable int, cgst int, sgst int, igst int, total int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT i.id, i.number, i.issued_at, i.seller, i.buyer, i.place_of_supply, i.lines, i.currency, i.taxable, i.cgst, i.sgst, i.igst, i.total
  FROM public.invoices i WHERE i.id = p_id;
$$;
--> statement-breakpoint
CREATE FUNCTION app.order_invoice_id(p_order_id uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT i.id FROM public.invoices i WHERE i.order_id = p_order_id;
$$;
--> statement-breakpoint
CREATE FUNCTION app.subscription_invoice_id(p_subscription_id uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT i.id FROM public.invoices i JOIN public.orders o ON o.id = i.order_id
  WHERE o.subscription_id = p_subscription_id ORDER BY o.subscription_seq DESC LIMIT 1;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.product_gst(uuid), app.get_invoice(uuid), app.order_invoice_id(uuid), app.subscription_invoice_id(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.product_gst(uuid), app.get_invoice(uuid), app.order_invoice_id(uuid), app.subscription_invoice_id(uuid) TO app_service;
