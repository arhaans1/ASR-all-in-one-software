-- Client payments: connected Razorpay/Stripe accounts, products and orders.

CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.payment_accounts FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.payment_accounts FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.payment_accounts ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY payment_accounts_all ON public.payment_accounts FOR ALL TO authenticated
  USING (app.can_manage_sub_account(sub_account_id)) WITH CHECK (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint
REVOKE ALL ON public.payment_accounts FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT (id, agency_id, sub_account_id, provider, public_key, key_hint, test_mode, created_by, created_at, updated_at),
  INSERT, UPDATE, DELETE ON public.payment_accounts TO authenticated;
--> statement-breakpoint

CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.products FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.products FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY products_select ON public.products FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'payments'));
--> statement-breakpoint
CREATE POLICY products_write ON public.products FOR ALL TO authenticated
  USING (app.can_manage_sub_account(sub_account_id)) WITH CHECK (app.can_manage_sub_account(sub_account_id));
--> statement-breakpoint

-- Orders are created and confirmed only by the functions below.
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.orders FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER UPDATE OF status OR DELETE ON public.orders FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE INSERT, UPDATE, TRUNCATE ON public.orders FROM anon, authenticated;
--> statement-breakpoint
CREATE POLICY orders_select ON public.orders FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'payments'));
--> statement-breakpoint

-- Everything needed to start a checkout for a product (the server decrypts the secret).
CREATE FUNCTION app.get_checkout(p_product_id uuid)
RETURNS TABLE (id uuid, agency_id uuid, sub_account_id uuid, name text, description text, amount int, currency text,
  provider text, status text, success_message text, redirect_url text, business_name text, branding jsonb,
  public_key text, encrypted_secret text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p.id, p.agency_id, p.sub_account_id, p.name, p.description, p.amount, p.currency, p.provider, p.status,
    p.success_message, p.redirect_url, s.name, a.branding, pa.public_key, pa.encrypted_secret
  FROM public.products p
  JOIN public.sub_accounts s ON s.id = p.sub_account_id
  JOIN public.agencies a ON a.id = p.agency_id
  LEFT JOIN public.payment_accounts pa ON pa.sub_account_id = p.sub_account_id AND pa.provider = p.provider
  WHERE p.id = p_product_id;
$$;
--> statement-breakpoint

-- Records a pending order once the provider has created the payment link / session.
CREATE FUNCTION app.create_order(p_order_id uuid, p_product_id uuid, p_provider_ref text, p_customer jsonb)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE p record;
BEGIN
  SELECT * INTO p FROM public.products WHERE id = p_product_id AND status = 'active';
  IF NOT FOUND THEN RAISE EXCEPTION 'product not available' USING ERRCODE = 'P0002'; END IF;
  IF pg_column_size(p_customer) > 2000 OR length(p_provider_ref) > 200 THEN RAISE EXCEPTION 'too large' USING ERRCODE = '22001'; END IF;
  INSERT INTO public.orders (id, agency_id, sub_account_id, product_id, product_name, amount, currency, provider, provider_ref, customer)
  VALUES (p_order_id, p.agency_id, p.sub_account_id, p.id, p.name, p.amount, p.currency, p.provider, p_provider_ref,
    jsonb_build_object('name', left(p_customer ->> 'name', 120), 'email', lower(left(p_customer ->> 'email', 200)), 'phone', left(p_customer ->> 'phone', 40)));
END;
$$;
--> statement-breakpoint

-- An order with what's needed to check its status with the provider.
CREATE FUNCTION app.get_order(p_order_id uuid)
RETURNS TABLE (id uuid, sub_account_id uuid, status text, provider text, provider_ref text, amount int, currency text,
  product_name text, success_message text, redirect_url text, business_name text, encrypted_secret text, public_key text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT o.id, o.sub_account_id, o.status, o.provider, o.provider_ref, o.amount, o.currency, o.product_name,
    p.success_message, p.redirect_url, s.name, pa.encrypted_secret, pa.public_key
  FROM public.orders o
  JOIN public.sub_accounts s ON s.id = o.sub_account_id
  LEFT JOIN public.products p ON p.id = o.product_id
  LEFT JOIN public.payment_accounts pa ON pa.sub_account_id = o.sub_account_id AND pa.provider = o.provider
  WHERE o.id = p_order_id;
$$;
--> statement-breakpoint

-- The webhook signing secret for a client's provider account.
CREATE FUNCTION app.get_webhook_secret(p_sub_account_id uuid, p_provider text)
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT pa.encrypted_webhook_secret FROM public.payment_accounts pa
  WHERE pa.sub_account_id = p_sub_account_id AND pa.provider = p_provider;
$$;
--> statement-breakpoint

-- Marks an order paid (idempotent). Called only after the server verified the payment with the
-- provider (signed webhook or status check). Creates/updates the contact, tags it, adds a note.
CREATE FUNCTION app.mark_order_paid(p_sub_account_id uuid, p_provider text, p_provider_ref text, p_payment_id text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  o record;
  v_contact uuid;
  v_tags text[];
BEGIN
  SELECT * INTO o FROM public.orders
  WHERE sub_account_id = p_sub_account_id AND provider = p_provider AND provider_ref = p_provider_ref
  FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF o.status = 'paid' THEN RETURN o.id; END IF;

  SELECT coalesce(p.tags, '{}') || ARRAY['customer'] INTO v_tags FROM public.products p WHERE p.id = o.product_id;
  v_contact := app.upsert_public_contact(o.agency_id, o.sub_account_id,
    jsonb_build_object('first_name', split_part(o.customer ->> 'name', ' ', 1),
      'last_name', nullif(substr(o.customer ->> 'name', length(split_part(o.customer ->> 'name', ' ', 1)) + 2), ''),
      'email', o.customer ->> 'email', 'phone', o.customer ->> 'phone'),
    coalesce(v_tags, ARRAY['customer']), 'Payment: ' || o.product_name);
  UPDATE public.orders SET status = 'paid', paid_at = now(), provider_payment_id = left(p_payment_id, 200), contact_id = v_contact
  WHERE id = o.id;
  INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
  VALUES (o.agency_id, o.sub_account_id, v_contact,
    'Paid ' || o.currency || ' ' || to_char(o.amount / 100.0, 'FM999999990.00') || ' for "' || o.product_name || '" (' || initcap(o.provider) || ' ' || coalesce(p_payment_id, '') || ')');
  RETURN o.id;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.get_checkout(uuid), app.create_order(uuid, uuid, text, jsonb), app.get_order(uuid),
  app.get_webhook_secret(uuid, text), app.mark_order_paid(uuid, text, text, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.get_checkout(uuid), app.create_order(uuid, uuid, text, jsonb), app.get_order(uuid),
  app.get_webhook_secret(uuid, text), app.mark_order_paid(uuid, text, text, text) TO anon;
