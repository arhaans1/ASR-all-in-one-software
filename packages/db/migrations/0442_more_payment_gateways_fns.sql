-- PayU, Cashfree and Instamojo (0441). Server-only helpers (app_service, withService) and the document checkout's
-- choice of gateway.

-- Whether a client's gateway account is in test mode: PayU, Cashfree and Instamojo use other hosts for their sandbox,
-- so the server needs it whenever it builds their credentials. Null when the account has no such gateway.
CREATE FUNCTION app.payment_account_test_mode(p_sub_account_id uuid, p_provider text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT pa.test_mode <> 0 FROM public.payment_accounts pa WHERE pa.sub_account_id = p_sub_account_id AND pa.provider = p_provider;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.payment_account_test_mode(uuid, text) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.payment_account_test_mode(uuid, text) TO app_service;
--> statement-breakpoint

-- PayU's start page (/api/pay/payu/start/<order>): the buyer's name, email and phone for the signed form PayU needs,
-- only for a pending PayU order made in the last day.
CREATE FUNCTION app.pending_order_payer(p_order_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('name', coalesce(o.customer ->> 'name', ''), 'email', coalesce(o.customer ->> 'email', ''), 'phone', coalesce(o.customer ->> 'phone', ''))
  FROM public.orders o
  WHERE o.id = p_order_id AND o.provider = 'payu' AND o.status = 'pending' AND o.created_at > now() - interval '1 day';
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.pending_order_payer(uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.pending_order_payer(uuid) TO app_service;
--> statement-breakpoint

-- Paying a document online (replaces 0362's version): the gateway is Razorpay, else Stripe, else PayU, Cashfree or
-- Instamojo (the first connected); a recurring estimate or contract needs Razorpay or Stripe (subscriptions).
CREATE OR REPLACE FUNCTION app.document_checkout(p_id uuid)
RETURNS TABLE (document_id uuid, sub_account_id uuid, label text, amount int, currency text, customer jsonb, provider text,
  public_key text, encrypted_secret text, pending_order_id uuid, pending_url text, recurring jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE d public.billing_documents; pa record; v_rec jsonb; v_pending uuid; v_url text; v_due int; v_label text;
BEGIN
  SELECT * INTO d FROM public.billing_documents WHERE id = p_id;
  IF NOT FOUND OR NOT app.document_payable(d) THEN RETURN; END IF;
  v_rec := app.document_recurring(d);
  v_due := app.document_due_now(d);
  IF v_rec IS NULL AND v_due <= 0 THEN RETURN; END IF;
  v_label := initcap(d.kind) || ' ' || d.number || CASE WHEN v_due < d.total THEN ' (part payment)' ELSE '' END;
  SELECT * INTO pa FROM public.payment_accounts a
  WHERE a.sub_account_id = d.sub_account_id AND (v_rec IS NULL OR a.provider IN ('razorpay', 'stripe'))
    -- INR-only gateways can't take another currency.
    AND (d.currency = 'INR' OR a.provider NOT IN ('payu', 'instamojo'))
  ORDER BY array_position(ARRAY['razorpay', 'stripe', 'payu', 'cashfree', 'instamojo'], a.provider) LIMIT 1;
  IF NOT FOUND THEN RETURN; END IF;
  IF v_rec IS NULL THEN
    SELECT x.id, x.checkout_url INTO v_pending, v_url FROM public.orders x
    WHERE x.document_id = d.id AND x.status = 'pending' AND x.amount = v_due AND x.provider = pa.provider AND x.checkout_url IS NOT NULL
      AND x.subscription_id IS NULL AND x.created_at > now() - interval '7 days'
    ORDER BY x.created_at DESC LIMIT 1;
  ELSE
    SELECT s.id, s.checkout_url INTO v_pending, v_url FROM public.subscriptions s
    WHERE s.document_id = d.id AND s.status = 'pending' AND s.paid_count = 0 AND s.amount = (v_rec ->> 'amount')::int
      AND s.provider = pa.provider AND s.checkout_url IS NOT NULL AND s.created_at > now() - interval '7 days'
    ORDER BY s.created_at DESC LIMIT 1;
  END IF;
  RETURN QUERY SELECT d.id, d.sub_account_id, v_label, CASE WHEN v_rec IS NULL THEN v_due ELSE d.total END, d.currency,
    jsonb_build_object('name', coalesce(nullif(d.client ->> 'name', ''), nullif(d.client ->> 'companyName', ''), 'Client'),
      'email', coalesce(nullif(d.client ->> 'email', ''), (SELECT c.email FROM public.contacts c WHERE c.id = d.contact_id), ''),
      'phone', coalesce(nullif(d.client ->> 'phone', ''), (SELECT c.phone FROM public.contacts c WHERE c.id = d.contact_id), '')),
    pa.provider, pa.public_key, pa.encrypted_secret, v_pending, v_url, v_rec;
END; $$;
