-- GST credit notes for refunds of invoiced orders (docs/PAYMENTS.md "Credit notes"). The database
-- issues one when a refund succeeds and the order has a tax invoice, numbered in its own series per
-- account and financial year (PREFIX/CN2627/0001, within GST's 16 characters).

-- Payments users read them; only the database writes them (app.issue_credit_note).
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.credit_notes FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE ON public.credit_notes FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.credit_notes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.credit_notes FROM anon;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE ON public.credit_notes FROM authenticated;
--> statement-breakpoint
CREATE POLICY credit_notes_select ON public.credit_notes FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'payments'));
--> statement-breakpoint

-- The credit note for a succeeded refund (the existing one when already issued). The refund (GST
-- included, like the order) is shared across the invoice's lines in proportion to their totals,
-- the last line taking what rounding leaves, and each line's GST is worked back out at its rate.
-- Never more than what's left of the invoice after earlier credit notes. NULL when the order has
-- no invoice.
CREATE FUNCTION app.issue_credit_note(p_refund_id uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  r record;
  inv record;
  v_id uuid;
  v_cancelled timestamptz;
  v_prefix text;
  v_amount int;
  v_out jsonb := '[]'::jsonb;
  l jsonb;
  v_n int;
  v_i int := 0;
  v_left int;
  v_rate int;
  v_gross int;
  v_taxable int;
  v_tax int;
  v_cgst int;
  v_sgst int;
  v_igst int;
  t_taxable int := 0;
  t_cgst int := 0;
  t_sgst int := 0;
  t_igst int := 0;
  v_fy text;
  v_seq int;
BEGIN
  SELECT * INTO r FROM public.refunds WHERE id = p_refund_id;
  IF NOT FOUND OR r.status <> 'succeeded' THEN RETURN NULL; END IF;
  SELECT * INTO inv FROM public.invoices WHERE order_id = r.order_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  -- Numbers come one at a time per account (the same lock as invoice numbers).
  SELECT invoice_prefix INTO v_prefix FROM public.tax_profiles WHERE sub_account_id = r.sub_account_id FOR UPDATE;
  v_prefix := coalesce(v_prefix, split_part(inv.number, '/', 1));

  SELECT id, cancelled_at INTO v_id, v_cancelled FROM public.credit_notes WHERE refund_id = r.id;
  IF v_id IS NOT NULL THEN
    -- The provider confirmed a refund it had reported as failed: the note stands again.
    IF v_cancelled IS NOT NULL THEN UPDATE public.credit_notes SET cancelled_at = NULL WHERE id = v_id; END IF;
    RETURN v_id;
  END IF;

  SELECT inv.total - coalesce(sum(c.total), 0) INTO v_left FROM public.credit_notes c WHERE c.invoice_id = inv.id AND c.cancelled_at IS NULL;
  v_amount := least(r.amount, v_left);
  IF v_amount <= 0 OR inv.total <= 0 THEN RETURN NULL; END IF;

  SELECT count(*) INTO v_n FROM jsonb_array_elements(inv.lines) x WHERE (x ->> 'total')::int > 0;
  v_left := v_amount;
  FOR l IN SELECT x FROM jsonb_array_elements(inv.lines) x WHERE (x ->> 'total')::int > 0 LOOP
    v_i := v_i + 1;
    v_rate := coalesce((l ->> 'rate')::int, 0);
    v_gross := CASE WHEN v_i = v_n THEN v_left ELSE least(v_left, round(v_amount::numeric * (l ->> 'total')::int / inv.total)::int) END;
    v_left := v_left - v_gross;
    IF v_gross <= 0 THEN CONTINUE; END IF;
    v_taxable := CASE WHEN v_rate > 0 THEN round(v_gross * 100.0 / (100 + v_rate))::int ELSE v_gross END;
    v_tax := v_gross - v_taxable;
    IF coalesce((l ->> 'igst')::int, 0) > 0 THEN
      v_igst := v_tax; v_cgst := 0; v_sgst := 0;
    ELSE
      v_igst := 0; v_cgst := v_tax / 2; v_sgst := v_tax - v_tax / 2;
    END IF;
    v_out := v_out || jsonb_build_object('name', l ->> 'name', 'hsnSac', l ->> 'hsnSac', 'rate', v_rate,
      'taxable', v_taxable, 'cgst', v_cgst, 'sgst', v_sgst, 'igst', v_igst, 'total', v_gross);
    t_taxable := t_taxable + v_taxable;
    t_cgst := t_cgst + v_cgst;
    t_sgst := t_sgst + v_sgst;
    t_igst := t_igst + v_igst;
  END LOOP;

  v_fy := app.fy_label(now());
  SELECT coalesce(max(c.seq), 0) + 1 INTO v_seq FROM public.credit_notes c WHERE c.sub_account_id = r.sub_account_id AND c.fy = v_fy;
  INSERT INTO public.credit_notes (agency_id, sub_account_id, invoice_id, refund_id, number, fy, seq, invoice_number, invoice_date, reason,
    seller, buyer, place_of_supply, lines, currency, taxable, cgst, sgst, igst, total)
  VALUES (r.agency_id, r.sub_account_id, inv.id, r.id,
    v_prefix || '/CN' || substr(v_fy, 3, 2) || substr(v_fy, 6, 2) || '/' || lpad(v_seq::text, 4, '0'), v_fy, v_seq,
    inv.number, inv.issued_at, left(r.reason, 500), inv.seller, inv.buyer, inv.place_of_supply, v_out, inv.currency,
    t_taxable, t_cgst, t_sgst, t_igst, v_amount)
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.issue_credit_note(uuid) FROM public;
--> statement-breakpoint

-- A refund that succeeds gets its credit note; one the provider later reverses marks it cancelled
-- (GST documents are kept, not deleted). A problem with the note never undoes the refund.
CREATE FUNCTION app.on_refund_credit_note() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.status = 'succeeded' AND (TG_OP = 'INSERT' OR OLD.status <> 'succeeded') THEN
    BEGIN
      PERFORM app.issue_credit_note(NEW.id);
    EXCEPTION WHEN others THEN
      RAISE WARNING 'credit note for refund % not issued: %', NEW.id, SQLERRM;
    END;
  ELSIF TG_OP = 'UPDATE' AND OLD.status = 'succeeded' AND NEW.status <> 'succeeded' THEN
    UPDATE public.credit_notes SET cancelled_at = now() WHERE refund_id = NEW.id AND cancelled_at IS NULL;
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.on_refund_credit_note() FROM public;
--> statement-breakpoint
CREATE TRIGGER issue_credit_note AFTER INSERT OR UPDATE OF status ON public.refunds
  FOR EACH ROW EXECUTE FUNCTION app.on_refund_credit_note();
--> statement-breakpoint

-- Payments → Orders → "Issue credit note": for refunds made before the order had its invoice (or
-- before credit notes existed).
CREATE FUNCTION app.request_credit_note(p_refund_id uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_sub uuid;
BEGIN
  SELECT sub_account_id INTO v_sub FROM public.refunds WHERE id = p_refund_id;
  IF v_sub IS NULL OR NOT app.can(v_sub, 'payments.manage') THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  RETURN app.issue_credit_note(p_refund_id);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.request_credit_note(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.request_credit_note(uuid) TO authenticated;
