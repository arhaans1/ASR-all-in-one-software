-- Paying a proposal's estimate, a contract or an invoice online (docs/DOCUMENTS.md "Paying online"). When a document
-- has "Offer a payment link" on, its page has a Pay button: the server makes a payment link with the account's own
-- Razorpay (or Stripe) and records a pending order with orders.document_id. When the provider confirms it (return
-- page or signed webhook, through app.mark_order_paid as for any order), the document is marked paid and, for an
-- estimate or contract, its paid invoice is made. Invoices made this way are emailed to the client by the tick.

ALTER TABLE public.orders ADD CONSTRAINT orders_document_fk FOREIGN KEY (document_id, sub_account_id)
  REFERENCES public.billing_documents (id, sub_account_id) ON DELETE SET NULL (document_id);
--> statement-breakpoint
CREATE INDEX orders_document_idx ON public.orders (document_id) WHERE document_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX billing_documents_email_due_idx ON public.billing_documents (created_at) WHERE auto_email AND emailed_at IS NULL;
--> statement-breakpoint

-- Whether the client can pay a document online now: the payment link is on, it has something to pay, it isn't paid or
-- void, an estimate is accepted and a contract signed (an invoice just needs to be sent), and the account has
-- connected Razorpay or Stripe.
CREATE FUNCTION app.document_payable(d public.billing_documents) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT d.payment_link AND d.total > 0 AND d.paid_at IS NULL AND d.status <> 'void' AND jsonb_array_length(d.lines) > 0
    AND CASE d.kind WHEN 'invoice' THEN d.status IN ('sent', 'viewed') WHEN 'estimate' THEN d.status = 'accepted'
      WHEN 'contract' THEN d.status = 'signed' ELSE false END
    AND EXISTS (SELECT 1 FROM public.payment_accounts pa WHERE pa.sub_account_id = d.sub_account_id);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.document_payable(public.billing_documents) FROM public, anon, authenticated;
--> statement-breakpoint

-- The client's copy, now also saying whether it can be paid online (replaces 0256's version).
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
    'paymentLink', d.payment_link, 'payOnline', app.document_payable(d), 'signerName', d.signer_name, 'signature', d.signature,
    'respondedAt', d.responded_at, 'declineReason', d.decline_reason, 'paidAt', d.paid_at, 'paymentMethod', d.payment_method,
    'business', v_business,
    'bank', CASE WHEN d.show_bank_details AND b.sub_account_id IS NOT NULL AND (b.bank_account_number IS NOT NULL OR b.upi_id IS NOT NULL) THEN
      jsonb_build_object('accountName', b.bank_account_name, 'accountNumber', b.bank_account_number, 'ifsc', b.bank_ifsc,
        'bankName', b.bank_name, 'branch', b.bank_branch, 'upiId', b.upi_id, 'note', b.payment_note) END);
END; $$;
--> statement-breakpoint

-- Server (after checking the signed link): what's needed to start paying a document online: its amount, the
-- account's provider keys (Razorpay first), and a pending payment for the same amount if one was started already (its
-- link is used again). Nothing when it can't be paid online.
CREATE FUNCTION app.document_checkout(p_id uuid)
RETURNS TABLE (document_id uuid, sub_account_id uuid, label text, amount int, currency text, customer jsonb, provider text,
  public_key text, encrypted_secret text, pending_order_id uuid, pending_url text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE d public.billing_documents; pa record; o record;
BEGIN
  SELECT * INTO d FROM public.billing_documents WHERE id = p_id;
  IF NOT FOUND OR NOT app.document_payable(d) THEN RETURN; END IF;
  SELECT * INTO pa FROM public.payment_accounts a WHERE a.sub_account_id = d.sub_account_id ORDER BY (a.provider = 'razorpay') DESC LIMIT 1;
  SELECT x.id, x.checkout_url INTO o FROM public.orders x
  WHERE x.document_id = d.id AND x.status = 'pending' AND x.amount = d.total AND x.provider = pa.provider AND x.checkout_url IS NOT NULL
    AND x.created_at > now() - interval '7 days'
  ORDER BY x.created_at DESC LIMIT 1;
  RETURN QUERY SELECT d.id, d.sub_account_id, initcap(d.kind) || ' ' || d.number, d.total, d.currency,
    jsonb_build_object('name', coalesce(nullif(d.client ->> 'name', ''), nullif(d.client ->> 'companyName', ''), 'Client'),
      'email', coalesce(nullif(d.client ->> 'email', ''), (SELECT c.email FROM public.contacts c WHERE c.id = d.contact_id), ''),
      'phone', coalesce(nullif(d.client ->> 'phone', ''), (SELECT c.phone FROM public.contacts c WHERE c.id = d.contact_id), '')),
    pa.provider, pa.public_key, pa.encrypted_secret, o.id, o.checkout_url;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.document_checkout(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.document_checkout(uuid) TO app_service;
--> statement-breakpoint

-- Server: records the payment just started with the provider (pending until the provider confirms it).
CREATE FUNCTION app.create_document_order(p_order_id uuid, p_document_id uuid, p_provider text, p_provider_ref text, p_url text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE d public.billing_documents;
BEGIN
  SELECT * INTO d FROM public.billing_documents WHERE id = p_document_id FOR UPDATE;
  IF NOT FOUND OR NOT app.document_payable(d) THEN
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
REVOKE ALL ON FUNCTION app.create_document_order(uuid, uuid, text, text, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.create_document_order(uuid, uuid, text, text, text) TO app_service;
--> statement-breakpoint

-- Makes the paid invoice for an estimate or contract (once): the same client, lines and GST setting, the next number
-- in the invoice series (GST or non-GST), marked paid with the payment, and queued to be emailed to the client.
-- Returns the invoice's id (the existing one when it was made already).
CREATE FUNCTION app.document_paid_invoice(p_document_id uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE d public.billing_documents; v_id uuid;
BEGIN
  SELECT * INTO d FROM public.billing_documents WHERE id = p_document_id;
  IF NOT FOUND OR d.kind = 'invoice' OR d.paid_at IS NULL THEN RETURN NULL; END IF;
  SELECT id INTO v_id FROM public.billing_documents WHERE source_document_id = d.id AND kind = 'invoice' AND status <> 'void'
  ORDER BY created_at LIMIT 1;
  IF v_id IS NOT NULL THEN
    UPDATE public.billing_documents SET paid_at = d.paid_at, paid_amount = d.paid_amount, payment_method = d.payment_method,
      payment_reference = d.payment_reference, status = CASE WHEN status = 'draft' THEN status ELSE 'paid' END
    WHERE id = v_id AND paid_at IS NULL;
    RETURN v_id;
  END IF;
  INSERT INTO public.billing_documents (agency_id, sub_account_id, kind, title, status, contact_id, company_id, client, gst_mode,
    place_of_supply, currency, lines, notes, terms, show_bank_details, payment_link, source_document_id, sent_at,
    paid_at, paid_amount, payment_method, payment_reference, auto_email, created_by)
  VALUES (d.agency_id, d.sub_account_id, 'invoice', d.title, 'paid', d.contact_id, d.company_id, d.client, d.gst_mode,
    d.place_of_supply, d.currency,
    (SELECT coalesce(jsonb_agg(jsonb_build_object('productId', l -> 'productId', 'name', l -> 'name', 'description', l -> 'description',
      'hsnSac', l -> 'hsnSac', 'qty', l -> 'qty', 'unitPrice', l -> 'unitPrice', 'rate', l -> 'rate')), '[]'::jsonb)
     FROM jsonb_array_elements(d.lines) l),
    d.notes, d.terms, false, false, d.id, now(), d.paid_at, d.paid_amount, d.payment_method, d.payment_reference, true, d.created_by)
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.document_paid_invoice(uuid) FROM public, anon, authenticated;
--> statement-breakpoint

-- A document's online payment went through (any path that marks the order paid): the document is paid, an estimate or
-- contract gets its paid invoice, and an invoice is emailed as paid. A problem here never undoes the payment.
CREATE FUNCTION app.on_document_order_paid() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE d public.billing_documents;
BEGIN
  BEGIN
    SELECT * INTO d FROM public.billing_documents WHERE id = NEW.document_id FOR UPDATE;
    IF NOT FOUND OR d.paid_at IS NOT NULL OR d.status = 'void' THEN RETURN NULL; END IF;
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
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.on_document_order_paid() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER document_order_paid AFTER UPDATE OF status ON public.orders
  FOR EACH ROW WHEN (NEW.status = 'paid' AND OLD.status = 'pending' AND NEW.document_id IS NOT NULL)
  EXECUTE FUNCTION app.on_document_order_paid();
--> statement-breakpoint

-- Paid orders (replaces 0128's version): a document's payment goes on the document's contact instead of matching one
-- by the client's email or phone.
CREATE OR REPLACE FUNCTION app.mark_order_paid(p_sub_account_id uuid, p_provider text, p_provider_ref text, p_payment_id text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  o record;
  v_contact uuid;
  v_tags text[];
  v_bump_name text;
  v_total int;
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
  IF o.subscription_id IS NOT NULL THEN
    SELECT s.total_count INTO v_total FROM public.subscriptions s WHERE s.id = o.subscription_id;
  END IF;
  -- A document's payment belongs to the document's contact (the client's details on it may be a company's).
  IF o.document_id IS NOT NULL AND o.contact_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = o.contact_id) THEN
    v_contact := o.contact_id;
    UPDATE public.contacts c SET tags = ARRAY(SELECT DISTINCT unnest(c.tags || ARRAY['customer'])) WHERE c.id = v_contact;
  ELSE
  v_contact := app.upsert_public_contact(o.agency_id, o.sub_account_id,
    jsonb_build_object('first_name', split_part(o.customer ->> 'name', ' ', 1),
      'last_name', nullif(substr(o.customer ->> 'name', length(split_part(o.customer ->> 'name', ' ', 1)) + 2), ''),
      'email', o.customer ->> 'email', 'phone', o.customer ->> 'phone'),
    coalesce(v_tags, ARRAY['customer']), 'Payment: ' || o.product_name);
  END IF;
  UPDATE public.orders SET status = 'paid', paid_at = now(), provider_payment_id = left(p_payment_id, 200), contact_id = v_contact
  WHERE id = o.id;
  INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
  VALUES (o.agency_id, o.sub_account_id, v_contact,
    'Paid ' || o.currency || ' ' || to_char(o.amount / 100.0, 'FM999999990.00') || ' for "' || o.product_name || '"'
      || CASE WHEN o.subscription_seq IS NOT NULL THEN ' (payment ' || o.subscription_seq || coalesce(' of ' || v_total, '') || ')' ELSE '' END
      || CASE WHEN v_bump_name IS NOT NULL THEN ' + order bump "' || v_bump_name || '"' ELSE '' END
      || CASE WHEN o.coupon_code IS NOT NULL THEN ' with coupon ' || o.coupon_code || ' (' || to_char(o.discount / 100.0, 'FM999999990.00') || ' off)' ELSE '' END
      || ' (' || initcap(o.provider) || ' ' || coalesce(p_payment_id, '') || ')');
  RETURN o.id;
END;
$$;
--> statement-breakpoint

-- Document payments have their own invoice (the document), so the checkout invoice isn't issued for them.
CREATE OR REPLACE FUNCTION app.on_order_paid_invoice() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.document_id IS NOT NULL THEN RETURN NULL; END IF;
  BEGIN
    PERFORM app.issue_invoice(NEW.id);
  EXCEPTION WHEN others THEN
    RAISE WARNING 'invoice for order % not issued: %', NEW.id, SQLERRM;
  END;
  RETURN NULL;
END; $$;
--> statement-breakpoint

-- Server (the tick): documents waiting to be emailed to the client, with the contact's email. Ones whose contact has
-- no email are skipped (marked) so they don't wait forever.
CREATE FUNCTION app.documents_email_due(p_limit int)
RETURNS TABLE (id uuid, sub_account_id uuid, contact_id uuid, email text, first_name text, kind text, number text, total int,
  currency text, business text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.billing_documents d SET emailed_at = now()
  WHERE d.auto_email AND d.emailed_at IS NULL AND NOT EXISTS (
    SELECT 1 FROM public.contacts c WHERE c.id = d.contact_id AND c.email IS NOT NULL AND c.email <> '');
  RETURN QUERY
  SELECT d.id, d.sub_account_id, d.contact_id, c.email, c.first_name, d.kind, d.number, d.total, d.currency, s.name
  FROM public.billing_documents d
  JOIN public.contacts c ON c.id = d.contact_id
  JOIN public.sub_accounts s ON s.id = d.sub_account_id AND s.status = 'active'
  WHERE d.auto_email AND d.emailed_at IS NULL
  ORDER BY d.created_at
  LIMIT least(greatest(p_limit, 1), 200);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.documents_email_due(int) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.documents_email_due(int) TO app_service;
--> statement-breakpoint

CREATE FUNCTION app.document_mark_emailed(p_id uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.billing_documents SET emailed_at = now() WHERE id = p_id AND emailed_at IS NULL;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.document_mark_emailed(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.document_mark_emailed(uuid) TO app_service;
