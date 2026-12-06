-- Partial payments and payment schedules on invoices (docs/DOCUMENTS.md "Partial payments and schedules"). Each payment
-- is a row; an invoice turns paid once its payments add up to the total. A schedule splits the total into parts (percent
-- of the total, due by a date); the client's Pay button pays the next part. Documents paid before this (paid_at set, no
-- payment rows) stay as they are.
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.billing_document_payments FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.billing_document_payments ALTER COLUMN created_by SET DEFAULT auth.uid();
--> statement-breakpoint
ALTER TABLE public.billing_document_payments ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Payments users read them; people with payments.manage record bank transfers, UPI, cash and cheques, and remove those.
-- Online payments are added only by the database when the provider confirms them, and are never removed (refund instead).
CREATE POLICY billing_document_payments_select ON public.billing_document_payments FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'payments'));
--> statement-breakpoint
CREATE POLICY billing_document_payments_insert ON public.billing_document_payments FOR INSERT TO authenticated
  WITH CHECK (app.has_module(sub_account_id, 'payments') AND app.can(sub_account_id, 'payments.manage')
    AND order_id IS NULL AND method <> 'razorpay');
--> statement-breakpoint
CREATE POLICY billing_document_payments_delete ON public.billing_document_payments FOR DELETE TO authenticated
  USING (app.has_module(sub_account_id, 'payments') AND app.can(sub_account_id, 'payments.manage') AND order_id IS NULL);
--> statement-breakpoint
REVOKE ALL ON public.billing_document_payments FROM anon;
--> statement-breakpoint
REVOKE UPDATE, TRUNCATE ON public.billing_document_payments FROM authenticated;
--> statement-breakpoint

-- What's been paid on a document through payment rows.
CREATE FUNCTION app.document_paid_so_far(p_id uuid) RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(sum(amount), 0)::int FROM public.billing_document_payments WHERE document_id = p_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.document_paid_so_far(uuid) FROM public, anon, authenticated;
--> statement-breakpoint

-- The parts of an invoice's schedule with their amounts (the last part takes the rounding) and what's left of each,
-- given what's been paid (paid parts are filled in order). Null without a schedule. Mirrors schedule_parts() in
-- packages/core/src/document-math.ts.
CREATE FUNCTION app.document_schedule(d public.billing_documents) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_paid bigint; v_n int; v_i int := 0; v_sum bigint := 0; v_cum bigint := 0; v_amount bigint; v_left bigint;
  v_out jsonb := '[]'; e jsonb;
BEGIN
  IF d.payment_schedule IS NULL OR jsonb_typeof(d.payment_schedule) <> 'array' THEN RETURN NULL; END IF;
  v_paid := CASE WHEN d.paid_at IS NOT NULL THEN d.total ELSE app.document_paid_so_far(d.id) END;
  v_n := jsonb_array_length(d.payment_schedule);
  FOR e IN SELECT x FROM jsonb_array_elements(d.payment_schedule) x LOOP
    v_i := v_i + 1;
    v_amount := CASE WHEN v_i = v_n THEN d.total - v_sum ELSE round(d.total * (e ->> 'percent')::numeric / 100) END;
    v_sum := v_sum + v_amount;
    v_cum := v_cum + v_amount;
    v_left := greatest(0, least(v_amount, v_cum - v_paid));
    v_out := v_out || jsonb_build_array(jsonb_build_object('label', e -> 'label', 'percent', (e ->> 'percent')::numeric,
      'dueDate', e ->> 'dueDate', 'amount', v_amount, 'left', v_left));
  END LOOP;
  RETURN v_out;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.document_schedule(public.billing_documents) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.document_schedule(public.billing_documents) TO authenticated;
--> statement-breakpoint

-- What the client pays now: the next part of the schedule that isn't paid, else what's left of the total.
CREATE FUNCTION app.document_due_now(d public.billing_documents) RETURNS int
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_balance int; v_parts jsonb;
BEGIN
  IF d.paid_at IS NOT NULL THEN RETURN 0; END IF;
  v_balance := greatest(0, d.total - app.document_paid_so_far(d.id));
  v_parts := app.document_schedule(d);
  IF v_parts IS NULL THEN RETURN v_balance; END IF;
  RETURN least(v_balance, coalesce((SELECT (x ->> 'left')::int FROM jsonb_array_elements(v_parts) x WHERE (x ->> 'left')::int > 0 LIMIT 1), v_balance));
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.document_due_now(public.billing_documents) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.document_due_now(public.billing_documents) TO authenticated;
--> statement-breakpoint

-- Before a payment is added: invoices only, not void or paid, and a payment the team records can't be more than what's
-- left. An online payment is always kept (the client paid), even if the team recorded one in the meantime.
CREATE FUNCTION app.billing_document_payment_check() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE d public.billing_documents; v_left int;
BEGIN
  SELECT * INTO d FROM public.billing_documents WHERE id = NEW.document_id FOR UPDATE;
  IF NOT FOUND OR d.kind <> 'invoice' THEN RAISE EXCEPTION 'payments in parts are for invoices' USING ERRCODE = 'P0001'; END IF;
  NEW.agency_id := d.agency_id;
  NEW.sub_account_id := d.sub_account_id;
  IF NEW.order_id IS NOT NULL THEN RETURN NEW; END IF;
  IF d.status = 'void' THEN RAISE EXCEPTION 'this invoice was voided' USING ERRCODE = 'P0001'; END IF;
  IF d.paid_at IS NOT NULL THEN RAISE EXCEPTION 'this invoice is already paid' USING ERRCODE = 'P0001'; END IF;
  v_left := d.total - app.document_paid_so_far(d.id);
  IF NEW.amount > v_left THEN
    RAISE EXCEPTION 'that''s more than what''s left to pay (₹%)', to_char(v_left / 100.0, 'FM99,99,99,99,990.00') USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.billing_document_payment_check() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER payment_check BEFORE INSERT ON public.billing_document_payments FOR EACH ROW EXECUTE FUNCTION app.billing_document_payment_check();
--> statement-breakpoint

-- After a payment is added or removed: the invoice turns paid once payments cover the total (with the latest payment's
-- method and reference, and emailed to the client when it was paid online), and back to unpaid when one is removed.
CREATE FUNCTION app.billing_document_payments_sync() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_id uuid := coalesce(NEW.document_id, OLD.document_id); d public.billing_documents; v_paid int; last record;
BEGIN
  SELECT * INTO d FROM public.billing_documents WHERE id = v_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  v_paid := app.document_paid_so_far(d.id);
  IF d.paid_at IS NULL AND v_paid >= d.total AND d.total > 0 THEN
    SELECT * INTO last FROM public.billing_document_payments WHERE document_id = d.id ORDER BY paid_at DESC, created_at DESC LIMIT 1;
    UPDATE public.billing_documents SET paid_at = last.paid_at, paid_amount = v_paid, payment_method = last.method,
      payment_reference = last.reference, status = CASE WHEN status IN ('draft', 'void') THEN status ELSE 'paid' END,
      auto_email = auto_email OR EXISTS (SELECT 1 FROM public.billing_document_payments p WHERE p.document_id = d.id AND p.order_id IS NOT NULL)
    WHERE id = d.id;
  ELSIF d.paid_at IS NOT NULL AND v_paid < d.total AND TG_OP = 'DELETE' THEN
    UPDATE public.billing_documents SET paid_at = NULL, paid_amount = NULL, payment_method = NULL, payment_reference = NULL,
      status = CASE WHEN status = 'paid' THEN CASE WHEN viewed_at IS NOT NULL THEN 'viewed' ELSE 'sent' END ELSE status END
    WHERE id = d.id;
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.billing_document_payments_sync() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER payments_sync AFTER INSERT OR DELETE ON public.billing_document_payments FOR EACH ROW EXECUTE FUNCTION app.billing_document_payments_sync();
--> statement-breakpoint

-- An invoice's schedule: invoices only, percents that add up to 100 with dates in order; and the total can't go below
-- what's been paid.
CREATE FUNCTION app.billing_document_schedule_check() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_total numeric := 0; v_prev date; e jsonb;
BEGIN
  IF NEW.payment_schedule IS NOT NULL THEN
    IF NEW.kind <> 'invoice' OR jsonb_typeof(NEW.payment_schedule) <> 'array' THEN
      RAISE EXCEPTION 'a payment schedule is for invoices' USING ERRCODE = '22023';
    END IF;
    FOR e IN SELECT x FROM jsonb_array_elements(NEW.payment_schedule) x LOOP
      IF jsonb_typeof(e) <> 'object' OR jsonb_typeof(e -> 'percent') <> 'number' OR (e ->> 'percent')::numeric <= 0
         OR (e ->> 'percent')::numeric >= 100 OR coalesce(e ->> 'dueDate', '') !~ '^\d{4}-\d{2}-\d{2}$'
         OR length(coalesce(e ->> 'label', '')) > 60 THEN
        RAISE EXCEPTION 'check the payment schedule' USING ERRCODE = '22023';
      END IF;
      IF v_prev IS NOT NULL AND (e ->> 'dueDate')::date < v_prev THEN RAISE EXCEPTION 'check the payment schedule' USING ERRCODE = '22023'; END IF;
      v_prev := (e ->> 'dueDate')::date;
      v_total := v_total + (e ->> 'percent')::numeric;
    END LOOP;
    IF v_total <> 100 THEN RAISE EXCEPTION 'check the payment schedule' USING ERRCODE = '22023'; END IF;
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.total < OLD.total AND NEW.total < app.document_paid_so_far(NEW.id) THEN
    RAISE EXCEPTION 'the total can''t be less than what''s been paid' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.billing_document_schedule_check() FROM public, anon, authenticated;
--> statement-breakpoint
-- After billing_document_prepare (trigger names run in order), so the total is the one worked out from the lines.
CREATE TRIGGER zz_schedule_check BEFORE INSERT OR UPDATE ON public.billing_documents FOR EACH ROW EXECUTE FUNCTION app.billing_document_schedule_check();
--> statement-breakpoint

-- The client's copy (replaces 0260's version), now with what's been paid, the schedule and what's due now.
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
    'amountPaid', CASE WHEN d.paid_at IS NOT NULL THEN coalesce(d.paid_amount, d.total) ELSE app.document_paid_so_far(d.id) END,
    'dueNow', app.document_due_now(d), 'schedule', app.document_schedule(d),
    'business', v_business,
    'bank', CASE WHEN d.show_bank_details AND b.sub_account_id IS NOT NULL AND (b.bank_account_number IS NOT NULL OR b.upi_id IS NOT NULL) THEN
      jsonb_build_object('accountName', b.bank_account_name, 'accountNumber', b.bank_account_number, 'ifsc', b.bank_ifsc,
        'bankName', b.bank_name, 'branch', b.bank_branch, 'upiId', b.upi_id, 'note', b.payment_note) END);
END; $$;
--> statement-breakpoint

-- Paying online (replaces 0260's version): a one-off payment is for what's due now (the next part of the schedule, or
-- what's left), and a pending payment page for that amount is used again.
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
  SELECT * INTO pa FROM public.payment_accounts a WHERE a.sub_account_id = d.sub_account_id
  ORDER BY (a.provider = 'razorpay') DESC LIMIT 1;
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
--> statement-breakpoint

-- Records the payment page just made (replaces 0260's version): for what's due now.
CREATE OR REPLACE FUNCTION app.create_document_order(p_order_id uuid, p_document_id uuid, p_provider text, p_provider_ref text, p_url text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE d public.billing_documents; v_due int;
BEGIN
  SELECT * INTO d FROM public.billing_documents WHERE id = p_document_id FOR UPDATE;
  IF NOT FOUND OR NOT app.document_payable(d) OR app.document_recurring(d) IS NOT NULL THEN
    RAISE EXCEPTION 'this document can''t be paid online now' USING ERRCODE = '22023';
  END IF;
  v_due := app.document_due_now(d);
  IF v_due <= 0 THEN RAISE EXCEPTION 'this document can''t be paid online now' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.orders (id, agency_id, sub_account_id, product_id, product_name, contact_id, amount, currency, provider,
    provider_ref, status, customer, subtotal, document_id, checkout_url)
  VALUES (p_order_id, d.agency_id, d.sub_account_id, NULL, left(initcap(d.kind) || ' ' || d.number, 200), d.contact_id, v_due,
    d.currency, p_provider, p_provider_ref, 'pending',
    jsonb_build_object('name', coalesce(nullif(d.client ->> 'name', ''), nullif(d.client ->> 'companyName', ''), 'Client'),
      'email', coalesce(nullif(d.client ->> 'email', ''), (SELECT c.email FROM public.contacts c WHERE c.id = d.contact_id), ''),
      'phone', coalesce(nullif(d.client ->> 'phone', ''), (SELECT c.phone FROM public.contacts c WHERE c.id = d.contact_id), '')),
    v_due, d.id, left(p_url, 500));
  RETURN p_order_id;
END; $$;
--> statement-breakpoint

-- A document's payment went through (replaces 0260's version). An invoice's one-off payment is added as a payment row
-- (the invoice turns paid once they cover the total); estimates, contracts and subscription charges work as before.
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
    IF d.kind = 'invoice' THEN
      INSERT INTO public.billing_document_payments (agency_id, sub_account_id, document_id, amount, method, reference, paid_at, order_id, created_by)
      VALUES (d.agency_id, d.sub_account_id, d.id, NEW.amount, CASE WHEN NEW.provider = 'razorpay' THEN 'razorpay' ELSE 'other' END,
        left(coalesce(NEW.provider_payment_id, NEW.provider_ref), 200), coalesce(NEW.paid_at, now()), NEW.id, NULL)
      ON CONFLICT (order_id) WHERE order_id IS NOT NULL DO NOTHING;
      RETURN NULL;
    END IF;
    IF d.paid_at IS NOT NULL OR d.status = 'void' THEN RETURN NULL; END IF;
    UPDATE public.billing_documents SET paid_at = coalesce(NEW.paid_at, now()), paid_amount = NEW.amount,
      payment_method = CASE WHEN NEW.provider = 'razorpay' THEN 'razorpay' ELSE 'other' END,
      payment_reference = left(coalesce(NEW.provider_payment_id, NEW.provider_ref), 200)
    WHERE id = d.id;
    PERFORM app.document_paid_invoice(d.id);
  EXCEPTION WHEN others THEN
    RAISE WARNING 'document % not marked paid for order %: %', NEW.document_id, NEW.id, SQLERRM;
  END;
  RETURN NULL;
END; $$;
--> statement-breakpoint

-- {{invoice.*}} merge fields (0331's "Invoice overdue" trigger): paid_amount also counts payments in parts, so
-- {{invoice.amount_due}} is what's left to pay.
CREATE OR REPLACE FUNCTION app.workflow_invoice(p_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('id', d.id, 'number', d.number, 'title', d.title, 'total', d.total,
    'paid_amount', CASE WHEN d.paid_at IS NOT NULL THEN coalesce(d.paid_amount, d.total) ELSE app.document_paid_so_far(d.id) END,
    'currency', d.currency, 'due_date', d.due_date, 'issue_date', d.issue_date, 'status', d.status)
  FROM public.workflow_enrollments e
  JOIN public.billing_documents d ON d.id::text = e.context ->> 'invoiceId' AND d.sub_account_id = e.sub_account_id
  WHERE e.id = p_id;
$$;
