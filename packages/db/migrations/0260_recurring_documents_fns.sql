-- Recurring estimates (docs/DOCUMENTS.md "Recurring estimates"): an estimate or contract with subscription or
-- instalment products starts a subscription with the account's own Razorpay (or Stripe) when the client pays online.
-- Each charge (the existing subscription_charged path, an order with subscription_id) makes a paid invoice with the
-- next number, in the estimate's GST or non-GST series, emailed to the client by the tick.

ALTER TABLE public.subscriptions ADD CONSTRAINT subscriptions_document_fk FOREIGN KEY (document_id, sub_account_id)
  REFERENCES public.billing_documents (id, sub_account_id) ON DELETE SET NULL (document_id);
--> statement-breakpoint
CREATE INDEX subscriptions_document_idx ON public.subscriptions (document_id) WHERE document_id IS NOT NULL;
--> statement-breakpoint
ALTER TABLE public.billing_documents ADD CONSTRAINT billing_documents_order_fk FOREIGN KEY (order_id, sub_account_id)
  REFERENCES public.orders (id, sub_account_id) ON DELETE SET NULL (order_id);
--> statement-breakpoint
CREATE UNIQUE INDEX billing_documents_order_key ON public.billing_documents (order_id) WHERE order_id IS NOT NULL;
--> statement-breakpoint

-- What an estimate or contract bills every period: its subscription or instalment products' lines (with GST), how
-- often, how many times (instalments), and the one-time lines added to the first charge. Null when it has none;
-- {"error": ...} when the recurring products don't share one billing period.
CREATE FUNCTION app.document_recurring(d public.billing_documents) RETURNS jsonb
LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE r record; f record; v_amount bigint := 0; v_once bigint := 0; v_n int := 0;
BEGIN
  IF d.kind NOT IN ('estimate', 'contract') THEN RETURN NULL; END IF;
  FOR r IN
    SELECT coalesce((x.l ->> 'total')::bigint, 0) AS total, p.billing, p.billing_interval, p.billing_interval_count, p.instalment_count
    FROM jsonb_array_elements(d.lines) AS x(l)
    LEFT JOIN public.products p ON p.sub_account_id = d.sub_account_id
      AND p.id = CASE WHEN (x.l ->> 'productId') ~ '^[0-9a-f-]{36}$' THEN (x.l ->> 'productId')::uuid END
  LOOP
    IF r.billing IN ('subscription', 'instalments') THEN
      IF v_n = 0 THEN
        f := r;
      ELSIF r.billing <> f.billing OR r.billing_interval <> f.billing_interval OR r.billing_interval_count <> f.billing_interval_count
         OR r.instalment_count IS DISTINCT FROM f.instalment_count THEN
        RETURN jsonb_build_object('error', 'All recurring items need the same billing period');
      END IF;
      v_n := v_n + 1;
      v_amount := v_amount + r.total;
    ELSE
      v_once := v_once + r.total;
    END IF;
  END LOOP;
  IF v_n = 0 THEN RETURN NULL; END IF;
  IF v_amount <= 0 THEN RETURN jsonb_build_object('error', 'The recurring items need a price'); END IF;
  RETURN jsonb_build_object('billing', f.billing, 'interval', f.billing_interval, 'intervalCount', f.billing_interval_count,
    'totalCount', f.instalment_count, 'amount', v_amount, 'oneTime', v_once, 'firstAmount', v_amount + v_once);
END; $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.document_recurring(public.billing_documents) FROM public, anon;
--> statement-breakpoint

GRANT EXECUTE ON FUNCTION app.document_recurring(public.billing_documents) TO authenticated;
--> statement-breakpoint

-- Paying online (replaces 0258's version): a recurring estimate or contract also needs its recurring products to share
-- one billing period, and the account's webhook (subscription charges arrive by webhook).
CREATE OR REPLACE FUNCTION app.document_payable(d public.billing_documents) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_rec jsonb;
BEGIN
  IF NOT (d.payment_link AND d.total > 0 AND d.paid_at IS NULL AND d.status <> 'void' AND jsonb_array_length(d.lines) > 0
    AND CASE d.kind WHEN 'invoice' THEN d.status IN ('sent', 'viewed') WHEN 'estimate' THEN d.status = 'accepted'
      WHEN 'contract' THEN d.status = 'signed' ELSE false END
    AND EXISTS (SELECT 1 FROM public.payment_accounts pa WHERE pa.sub_account_id = d.sub_account_id)) THEN
    RETURN false;
  END IF;
  v_rec := app.document_recurring(d);
  IF v_rec IS NULL THEN RETURN true; END IF;
  RETURN NOT v_rec ? 'error' AND EXISTS (
    SELECT 1 FROM public.payment_accounts pa WHERE pa.sub_account_id = d.sub_account_id AND pa.has_webhook_secret);
END; $$;
--> statement-breakpoint

-- The client's copy, now also with what a recurring estimate bills (replaces 0258's version).
CREATE OR REPLACE FUNCTION app.document_public(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE d public.billing_documents; b record; v_business text;
BEGIN
  SELECT * INTO d FROM public.billing_documents WHERE id = p_id AND status <> 'draft';
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT name INTO v_business FROM public.sub_accounts WHERE id = d.sub_account_id AND status = 'active';
  IF v_business IS NULL THEN RETURN NULL; END IF;
  IF d.status = 'sent' OR d.viewed_at IS NULL THEN
    UPDATE public.billing_documents SET viewed_at = coalesce(viewed_at, now()), status = CASE WHEN status = 'sent' THEN 'viewed' ELSE status END
    WHERE id = d.id RETURNING * INTO d;
  END IF;
  SELECT * INTO b FROM public.billing_settings WHERE sub_account_id = d.sub_account_id;
  RETURN jsonb_build_object('id', d.id, 'kind', d.kind, 'number', d.number, 'title', d.title, 'status', d.status, 'client', d.client,
    'seller', d.seller, 'gstMode', d.gst_mode, 'placeOfSupply', d.place_of_supply, 'currency', d.currency, 'lines', d.lines,
    'subtotal', d.subtotal, 'cgst', d.cgst, 'sgst', d.sgst, 'igst', d.igst, 'total', d.total, 'issueDate', d.issue_date,
    'dueDate', d.due_date, 'body', d.body, 'notes', d.notes, 'terms', d.terms, 'requiresSignature', d.requires_signature,
    'paymentLink', d.payment_link, 'payOnline', app.document_payable(d), 'recurring', app.document_recurring(d), 'signerName', d.signer_name, 'signature', d.signature,
    'respondedAt', d.responded_at, 'declineReason', d.decline_reason, 'paidAt', d.paid_at, 'paymentMethod', d.payment_method,
    'business', v_business,
    'bank', CASE WHEN d.show_bank_details AND b.sub_account_id IS NOT NULL AND (b.bank_account_number IS NOT NULL OR b.upi_id IS NOT NULL) THEN
      jsonb_build_object('accountName', b.bank_account_name, 'accountNumber', b.bank_account_number, 'ifsc', b.bank_ifsc,
        'bankName', b.bank_name, 'branch', b.bank_branch, 'upiId', b.upi_id, 'note', b.payment_note) END);
END; $$;
--> statement-breakpoint

-- Server (after checking the signed link): what's needed to start paying online, now with the recurring part. A pending
-- payment page (a payment link, or a subscription for a recurring document) for the same amount is used again.
DROP FUNCTION app.document_checkout(uuid);
--> statement-breakpoint
CREATE FUNCTION app.document_checkout(p_id uuid)
RETURNS TABLE (document_id uuid, sub_account_id uuid, label text, amount int, currency text, customer jsonb, provider text,
  public_key text, encrypted_secret text, pending_order_id uuid, pending_url text, recurring jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE d public.billing_documents; pa record; v_rec jsonb; v_pending uuid; v_url text;
BEGIN
  SELECT * INTO d FROM public.billing_documents WHERE id = p_id;
  IF NOT FOUND OR NOT app.document_payable(d) THEN RETURN; END IF;
  v_rec := app.document_recurring(d);
  SELECT * INTO pa FROM public.payment_accounts a WHERE a.sub_account_id = d.sub_account_id
  ORDER BY (a.provider = 'razorpay') DESC LIMIT 1;
  IF v_rec IS NULL THEN
    SELECT x.id, x.checkout_url INTO v_pending, v_url FROM public.orders x
    WHERE x.document_id = d.id AND x.status = 'pending' AND x.amount = d.total AND x.provider = pa.provider AND x.checkout_url IS NOT NULL
      AND x.subscription_id IS NULL AND x.created_at > now() - interval '7 days'
    ORDER BY x.created_at DESC LIMIT 1;
  ELSE
    SELECT s.id, s.checkout_url INTO v_pending, v_url FROM public.subscriptions s
    WHERE s.document_id = d.id AND s.status = 'pending' AND s.paid_count = 0 AND s.amount = (v_rec ->> 'amount')::int
      AND s.provider = pa.provider AND s.checkout_url IS NOT NULL AND s.created_at > now() - interval '7 days'
    ORDER BY s.created_at DESC LIMIT 1;
  END IF;
  RETURN QUERY SELECT d.id, d.sub_account_id, initcap(d.kind) || ' ' || d.number, d.total, d.currency,
    jsonb_build_object('name', coalesce(nullif(d.client ->> 'name', ''), nullif(d.client ->> 'companyName', ''), 'Client'),
      'email', coalesce(nullif(d.client ->> 'email', ''), (SELECT c.email FROM public.contacts c WHERE c.id = d.contact_id), ''),
      'phone', coalesce(nullif(d.client ->> 'phone', ''), (SELECT c.phone FROM public.contacts c WHERE c.id = d.contact_id), '')),
    pa.provider, pa.public_key, pa.encrypted_secret, v_pending, v_url, v_rec;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.document_checkout(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.document_checkout(uuid) TO app_service;
--> statement-breakpoint

-- Server: records the subscription just started with the provider for a recurring estimate or contract (pending until
-- its first charge). Charges then go through app.subscription_charged like any subscription.
CREATE FUNCTION app.create_document_subscription(p_id uuid, p_document_id uuid, p_provider text, p_provider_ref text,
  p_provider_sub_id text, p_url text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE d public.billing_documents; v_rec jsonb;
BEGIN
  SELECT * INTO d FROM public.billing_documents WHERE id = p_document_id FOR UPDATE;
  IF NOT FOUND OR NOT app.document_payable(d) THEN
    RAISE EXCEPTION 'this document can''t be paid online now' USING ERRCODE = '22023';
  END IF;
  v_rec := app.document_recurring(d);
  IF v_rec IS NULL OR v_rec ? 'error' THEN
    RAISE EXCEPTION 'this document has no recurring items' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.subscriptions (id, agency_id, sub_account_id, product_id, product_name, contact_id, provider, provider_ref,
    provider_subscription_id, billing, status, amount, currency, interval, interval_count, total_count, end_revokes_access,
    customer, document_id, checkout_url)
  VALUES (p_id, d.agency_id, d.sub_account_id, NULL, left(initcap(d.kind) || ' ' || d.number, 200), d.contact_id, p_provider,
    p_provider_ref, p_provider_sub_id, v_rec ->> 'billing', 'pending', (v_rec ->> 'amount')::int, d.currency, v_rec ->> 'interval',
    (v_rec ->> 'intervalCount')::int, (v_rec ->> 'totalCount')::int, false,
    jsonb_build_object('name', coalesce(nullif(d.client ->> 'name', ''), nullif(d.client ->> 'companyName', ''), 'Client'),
      'email', coalesce(nullif(d.client ->> 'email', ''), (SELECT c.email FROM public.contacts c WHERE c.id = d.contact_id), ''),
      'phone', coalesce(nullif(d.client ->> 'phone', ''), (SELECT c.phone FROM public.contacts c WHERE c.id = d.contact_id), '')),
    d.id, left(p_url, 500));
  RETURN p_id;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.create_document_subscription(uuid, uuid, text, text, text, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.create_document_subscription(uuid, uuid, text, text, text, text) TO app_service;
--> statement-breakpoint

-- A recurring document's payment page is only a subscription: no one-off payment link for it.
CREATE OR REPLACE FUNCTION app.create_document_order(p_order_id uuid, p_document_id uuid, p_provider text, p_provider_ref text, p_url text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE d public.billing_documents;
BEGIN
  SELECT * INTO d FROM public.billing_documents WHERE id = p_document_id FOR UPDATE;
  IF NOT FOUND OR NOT app.document_payable(d) OR app.document_recurring(d) IS NOT NULL THEN
    RAISE EXCEPTION 'this document can''t be paid online now' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.orders (id, agency_id, sub_account_id, product_id, product_name, contact_id, amount, currency, provider,
    provider_ref, status, customer, subtotal, document_id, checkout_url)
  VALUES (p_order_id, d.agency_id, d.sub_account_id, NULL, left(initcap(d.kind) || ' ' || d.number, 200), d.contact_id, d.total,
    d.currency, p_provider, p_provider_ref, 'pending',
    jsonb_build_object('name', coalesce(nullif(d.client ->> 'name', ''), nullif(d.client ->> 'companyName', ''), 'Client'),
      'email', coalesce(nullif(d.client ->> 'email', ''), (SELECT c.email FROM public.contacts c WHERE c.id = d.contact_id), ''),
      'phone', coalesce(nullif(d.client ->> 'phone', ''), (SELECT c.phone FROM public.contacts c WHERE c.id = d.contact_id), '')),
    d.total, d.id, left(p_url, 500));
  RETURN p_order_id;
END; $$;
--> statement-breakpoint

-- A charge of a document's subscription belongs to the document (and its contact), so the payment goes on that contact,
-- no checkout invoice is issued, and document_order_paid makes the charge's invoice.
CREATE FUNCTION app.order_subscription_document() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE s record;
BEGIN
  SELECT x.document_id, x.contact_id INTO s FROM public.subscriptions x WHERE x.id = NEW.subscription_id;
  IF s.document_id IS NOT NULL AND NEW.document_id IS NULL THEN
    NEW.document_id := s.document_id;
    NEW.contact_id := coalesce(NEW.contact_id, s.contact_id);
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.order_subscription_document() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER order_subscription_document BEFORE INSERT ON public.orders
  FOR EACH ROW WHEN (NEW.subscription_id IS NOT NULL) EXECUTE FUNCTION app.order_subscription_document();
--> statement-breakpoint

-- The paid invoice for one subscription charge (once per charge): the estimate's client and GST setting, its recurring
-- lines (and, on the first charge, its one-time lines), the next number in the invoice series, marked paid and queued
-- to be emailed.
CREATE FUNCTION app.document_charge_invoice(p_order_id uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE o public.orders; d public.billing_documents; v_id uuid; v_lines jsonb; v_seq int;
BEGIN
  SELECT * INTO o FROM public.orders WHERE id = p_order_id;
  IF NOT FOUND OR o.document_id IS NULL OR o.subscription_id IS NULL OR o.status <> 'paid' THEN RETURN NULL; END IF;
  SELECT id INTO v_id FROM public.billing_documents WHERE order_id = o.id;
  IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  SELECT * INTO d FROM public.billing_documents WHERE id = o.document_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  v_seq := coalesce(o.subscription_seq, 1);
  SELECT coalesce(jsonb_agg(jsonb_build_object('productId', x.l -> 'productId', 'name', x.l -> 'name', 'description', x.l -> 'description',
      'hsnSac', x.l -> 'hsnSac', 'qty', x.l -> 'qty', 'unitPrice', x.l -> 'unitPrice', 'rate', x.l -> 'rate') ORDER BY x.n), '[]'::jsonb)
  INTO v_lines
  FROM jsonb_array_elements(d.lines) WITH ORDINALITY AS x(l, n)
  LEFT JOIN public.products p ON p.sub_account_id = d.sub_account_id
    AND p.id = CASE WHEN (x.l ->> 'productId') ~ '^[0-9a-f-]{36}$' THEN (x.l ->> 'productId')::uuid END
  WHERE v_seq = 1 OR p.billing IN ('subscription', 'instalments');
  IF jsonb_array_length(v_lines) = 0 THEN RETURN NULL; END IF;
  INSERT INTO public.billing_documents (agency_id, sub_account_id, kind, title, status, contact_id, company_id, client, gst_mode,
    place_of_supply, currency, lines, notes, terms, show_bank_details, payment_link, source_document_id, sent_at,
    paid_at, paid_amount, payment_method, payment_reference, auto_email, order_id, created_by)
  VALUES (d.agency_id, d.sub_account_id, 'invoice', left(coalesce(nullif(d.title, '') || ' · ', '') || 'payment ' || v_seq, 200), 'paid',
    d.contact_id, d.company_id, d.client, d.gst_mode, d.place_of_supply, d.currency, v_lines, d.notes, d.terms, false, false, d.id,
    now(), coalesce(o.paid_at, now()), o.amount, CASE WHEN o.provider = 'razorpay' THEN 'razorpay' ELSE 'other' END,
    left(coalesce(o.provider_payment_id, o.provider_ref), 200), true, o.id, d.created_by)
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.document_charge_invoice(uuid) FROM public, anon, authenticated;
--> statement-breakpoint

-- A document's payment went through (replaces 0258's version): a subscription charge makes that charge's invoice (and
-- the first one marks the estimate paid); a one-off payment works as before. A problem here never undoes the payment.
CREATE OR REPLACE FUNCTION app.on_document_order_paid() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE d public.billing_documents;
BEGIN
  BEGIN
    SELECT * INTO d FROM public.billing_documents WHERE id = NEW.document_id FOR UPDATE;
    IF NOT FOUND THEN RETURN NULL; END IF;
    IF NEW.subscription_id IS NOT NULL THEN
      IF d.paid_at IS NULL AND d.status <> 'void' THEN
        UPDATE public.billing_documents SET paid_at = coalesce(NEW.paid_at, now()), paid_amount = NEW.amount,
          payment_method = CASE WHEN NEW.provider = 'razorpay' THEN 'razorpay' ELSE 'other' END,
          payment_reference = left(coalesce(NEW.provider_payment_id, NEW.provider_ref), 200)
        WHERE id = d.id;
      END IF;
      PERFORM app.document_charge_invoice(NEW.id);
      RETURN NULL;
    END IF;
    IF d.paid_at IS NOT NULL OR d.status = 'void' THEN RETURN NULL; END IF;
    UPDATE public.billing_documents SET paid_at = coalesce(NEW.paid_at, now()), paid_amount = NEW.amount,
      payment_method = CASE WHEN NEW.provider = 'razorpay' THEN 'razorpay' ELSE 'other' END,
      payment_reference = left(coalesce(NEW.provider_payment_id, NEW.provider_ref), 200),
      status = CASE WHEN kind = 'invoice' THEN 'paid' ELSE status END,
      auto_email = auto_email OR kind = 'invoice'
    WHERE id = d.id;
    PERFORM app.document_paid_invoice(d.id);
  EXCEPTION WHEN others THEN
    RAISE WARNING 'document % not marked paid for order %: %', NEW.document_id, NEW.id, SQLERRM;
  END;
  RETURN NULL;
END; $$;
