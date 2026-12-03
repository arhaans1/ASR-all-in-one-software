-- After-payment offers (upsell / downsell), docs/PAYMENTS.md "Upsells and downsells".

-- A product's offers: other one-time products of the same account, same currency and provider (the
-- buyer pays the same way), not a client plan. Offers only follow one-time products.
CREATE FUNCTION app.check_product_offers() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE o record; v_id uuid; v_step text;
BEGIN
  IF NEW.upsell_product_id IS NULL AND NEW.downsell_product_id IS NULL THEN
    NEW.upsell_headline := NULL; NEW.upsell_description := NULL; NEW.downsell_headline := NULL; NEW.downsell_description := NULL;
    RETURN NEW;
  END IF;
  IF NEW.billing <> 'one_time' THEN
    RAISE EXCEPTION 'upsells and downsells follow one-time products only' USING ERRCODE = '22023';
  END IF;
  IF NEW.upsell_product_id IS NOT DISTINCT FROM NEW.downsell_product_id THEN
    RAISE EXCEPTION 'pick different products for the upsell and the downsell' USING ERRCODE = '22023';
  END IF;
  FOREACH v_step IN ARRAY ARRAY['upsell', 'downsell'] LOOP
    v_id := CASE v_step WHEN 'upsell' THEN NEW.upsell_product_id ELSE NEW.downsell_product_id END;
    CONTINUE WHEN v_id IS NULL;
    SELECT * INTO o FROM public.products WHERE id = v_id AND sub_account_id = NEW.sub_account_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'pick one of your products as the %', v_step USING ERRCODE = '22023'; END IF;
    IF o.currency <> NEW.currency OR o.provider <> NEW.provider THEN
      RAISE EXCEPTION 'the % must use the same currency and payment provider', v_step USING ERRCODE = '22023';
    END IF;
    IF o.billing <> 'one_time' THEN RAISE EXCEPTION 'the % must be a one-time product', v_step USING ERRCODE = '22023'; END IF;
    IF o.saas_plan_id IS NOT NULL THEN RAISE EXCEPTION 'a product that sells a client plan can''t be an upsell or downsell' USING ERRCODE = '22023'; END IF;
  END LOOP;
  NEW.upsell_headline := CASE WHEN NEW.upsell_product_id IS NULL THEN NULL ELSE left(nullif(trim(NEW.upsell_headline), ''), 200) END;
  NEW.upsell_description := CASE WHEN NEW.upsell_product_id IS NULL THEN NULL ELSE left(nullif(trim(NEW.upsell_description), ''), 2000) END;
  NEW.downsell_headline := CASE WHEN NEW.downsell_product_id IS NULL THEN NULL ELSE left(nullif(trim(NEW.downsell_headline), ''), 200) END;
  NEW.downsell_description := CASE WHEN NEW.downsell_product_id IS NULL THEN NULL ELSE left(nullif(trim(NEW.downsell_description), ''), 2000) END;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.check_product_offers() FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER check_offers BEFORE INSERT OR UPDATE OF upsell_product_id, upsell_headline, upsell_description, downsell_product_id,
  downsell_headline, downsell_description, currency, provider, billing ON public.products
  FOR EACH ROW EXECUTE FUNCTION app.check_product_offers();
--> statement-breakpoint

-- The offer a buyer sees after paying for an order (step 'upsell' or 'downsell'), or null when that
-- order has none: the order must be a paid one-time purchase (not itself an offer). `expired` once two
-- hours have passed since the payment. `existing` is the offer's order if they already said yes.
CREATE FUNCTION app.get_offer(p_parent uuid, p_step text) RETURNS jsonb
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
    AND billing = 'one_time' AND currency = par.currency AND provider = par.provider;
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
--> statement-breakpoint

-- Records the buyer's "yes" (pending until the provider confirms the payment): one order per offer,
-- for the parent's buyer, priced again here. Saying yes again while it's pending points the same order
-- at the new checkout; once it's paid it can't be bought twice.
CREATE FUNCTION app.create_offer_order(p_order_id uuid, p_parent uuid, p_step text, p_provider_ref text, p_checkout_url text, p_amount int)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v jsonb; par record; o record; q record; v_existing uuid; v_status text;
BEGIN
  v := app.get_offer(p_parent, p_step);
  IF v IS NULL THEN RAISE EXCEPTION 'this offer isn''t available' USING ERRCODE = 'P0002'; END IF;
  IF (v ->> 'expired')::boolean THEN RAISE EXCEPTION 'this offer has expired' USING ERRCODE = '22023'; END IF;
  IF length(p_provider_ref) > 200 OR length(coalesce(p_checkout_url, '')) > 1000 THEN RAISE EXCEPTION 'too large' USING ERRCODE = '22001'; END IF;
  SELECT * INTO par FROM public.orders WHERE id = p_parent;
  SELECT * INTO o FROM public.products WHERE id = (v -> 'offer' ->> 'product_id')::uuid;
  SELECT * INTO q FROM app.price_checkout(o.id, false, NULL);
  IF q.amount <> p_amount THEN RAISE EXCEPTION 'the price changed, please try again' USING ERRCODE = '22023'; END IF;
  SELECT id, status INTO v_existing, v_status FROM public.orders WHERE parent_order_id = p_parent AND offer_step = p_step FOR UPDATE;
  IF v_existing IS NOT NULL THEN
    IF v_status <> 'pending' AND v_status <> 'failed' THEN RAISE EXCEPTION 'already added to your order' USING ERRCODE = '22023'; END IF;
    UPDATE public.orders SET provider_ref = p_provider_ref, checkout_url = p_checkout_url, amount = q.amount, subtotal = q.subtotal,
      tax_amount = q.amount - q.subtotal, tax_lines = app.checkout_tax_lines(o.id, NULL, 0, q.subtotal, 0), status = 'pending'
    WHERE id = v_existing;
    RETURN v_existing;
  END IF;
  INSERT INTO public.orders (id, agency_id, sub_account_id, product_id, product_name, amount, currency, provider, provider_ref, customer,
    subtotal, discount, tax_amount, tax_lines, tracking, parent_order_id, offer_step, checkout_url)
  VALUES (p_order_id, par.agency_id, par.sub_account_id, o.id, o.name, q.amount, o.currency, o.provider, p_provider_ref, par.customer,
    q.subtotal, 0, q.amount - q.subtotal, app.checkout_tax_lines(o.id, NULL, 0, q.subtotal, 0), par.tracking, p_parent, p_step, p_checkout_url);
  RETURN p_order_id;
END; $$;
--> statement-breakpoint

-- Where the buyer goes after an order: its offers (for a main one-time order), or, for an offer's own
-- order, back to the main order's thank-you page.
CREATE FUNCTION app.order_offer_state(p_order uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'parent_order_id', o.parent_order_id,
    'step', o.offer_step,
    'has_downsell', o.offer_step = 'upsell' AND pp.downsell_product_id IS NOT NULL,
    'first_offer', CASE WHEN o.parent_order_id IS NULL AND o.subscription_id IS NULL
      THEN CASE WHEN p.upsell_product_id IS NOT NULL THEN 'upsell' WHEN p.downsell_product_id IS NOT NULL THEN 'downsell' END END)
  FROM public.orders o
  LEFT JOIN public.products p ON p.id = o.product_id
  LEFT JOIN public.orders po ON po.id = o.parent_order_id
  LEFT JOIN public.products pp ON pp.id = po.product_id
  WHERE o.id = p_order;
$$;
--> statement-breakpoint

-- Whether a product's checkout should let Stripe keep the card for a one-click offer afterwards.
CREATE FUNCTION app.product_has_offers(p_product uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce((SELECT upsell_product_id IS NOT NULL OR downsell_product_id IS NOT NULL FROM public.products WHERE id = p_product), false);
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.get_offer(uuid, text), app.create_offer_order(uuid, uuid, text, text, text, int), app.order_offer_state(uuid),
  app.product_has_offers(uuid) FROM PUBLIC, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.get_offer(uuid, text), app.create_offer_order(uuid, uuid, text, text, text, int), app.order_offer_state(uuid),
  app.product_has_offers(uuid) TO app_service;
