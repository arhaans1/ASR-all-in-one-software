-- Buyers get their GST invoice by email when it's issued, and their credit note when a refund is (docs/PAYMENTS.md
-- "Invoice and credit note emails"). Invoices and credit notes issued before this are treated as already sent.
UPDATE public.invoices SET emailed_at = issued_at WHERE emailed_at IS NULL;
--> statement-breakpoint
UPDATE public.credit_notes SET emailed_at = issued_at WHERE emailed_at IS NULL;
--> statement-breakpoint
CREATE INDEX invoices_email_due_idx ON public.invoices (issued_at) WHERE emailed_at IS NULL;
--> statement-breakpoint
CREATE INDEX credit_notes_email_due_idx ON public.credit_notes (issued_at) WHERE emailed_at IS NULL;
--> statement-breakpoint

-- The tick: invoices and credit notes waiting for their email, oldest first. Ones that won't be sent are marked done
-- first: the account turned buyer emails off, the order has no contact with an email, the order came from a document
-- (the document's own "paid" email covers it), a credit note was cancelled, or it's more than 7 days old.
CREATE FUNCTION app.invoice_emails_due(p_limit int)
RETURNS TABLE (kind text, id uuid, sub_account_id uuid, contact_id uuid, email text, first_name text, number text, total int,
  currency text, business text, invoice_number text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.invoices i SET emailed_at = now()
  FROM public.orders o
  WHERE o.id = i.order_id AND i.emailed_at IS NULL AND (
    i.issued_at < now() - interval '7 days'
    OR o.document_id IS NOT NULL
    OR EXISTS (SELECT 1 FROM public.tax_profiles tp WHERE tp.sub_account_id = i.sub_account_id AND NOT tp.email_buyers)
    OR NOT EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = o.contact_id
      AND coalesce(nullif(i.buyer->>'email', ''), nullif(c.email, '')) IS NOT NULL));
  UPDATE public.credit_notes n SET emailed_at = now()
  FROM public.invoices i JOIN public.orders o ON o.id = i.order_id
  WHERE i.id = n.invoice_id AND n.emailed_at IS NULL AND (
    n.issued_at < now() - interval '7 days'
    OR n.cancelled_at IS NOT NULL
    OR o.document_id IS NOT NULL
    OR EXISTS (SELECT 1 FROM public.tax_profiles tp WHERE tp.sub_account_id = n.sub_account_id AND NOT tp.email_buyers)
    OR NOT EXISTS (SELECT 1 FROM public.contacts c WHERE c.id = o.contact_id
      AND coalesce(nullif(n.buyer->>'email', ''), nullif(c.email, '')) IS NOT NULL));
  RETURN QUERY
  SELECT * FROM (
    SELECT 'invoice'::text, i.id, i.sub_account_id, c.id, coalesce(nullif(i.buyer->>'email', ''), c.email), c.first_name,
      i.number, i.total, i.currency, coalesce(nullif(i.seller->>'businessName', ''), s.name), NULL::text
    FROM public.invoices i
    JOIN public.orders o ON o.id = i.order_id
    JOIN public.contacts c ON c.id = o.contact_id
    JOIN public.sub_accounts s ON s.id = i.sub_account_id AND s.status = 'active'
    WHERE i.emailed_at IS NULL
    UNION ALL
    SELECT 'credit_note'::text, n.id, n.sub_account_id, c.id, coalesce(nullif(n.buyer->>'email', ''), c.email), c.first_name,
      n.number, n.total, n.currency, coalesce(nullif(n.seller->>'businessName', ''), s.name), n.invoice_number
    FROM public.credit_notes n
    JOIN public.invoices i ON i.id = n.invoice_id
    JOIN public.orders o ON o.id = i.order_id
    JOIN public.contacts c ON c.id = o.contact_id
    JOIN public.sub_accounts s ON s.id = n.sub_account_id AND s.status = 'active'
    WHERE n.emailed_at IS NULL
  ) due
  LIMIT least(greatest(p_limit, 1), 200);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.invoice_emails_due(int) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.invoice_emails_due(int) TO app_service;
--> statement-breakpoint

-- Marks one as sent before the email goes (a failed send isn't retried; the buyer can still open it from the thank-you
-- page, and the team can share the link).
CREATE FUNCTION app.invoice_mark_emailed(p_kind text, p_id uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_kind = 'invoice' THEN
    UPDATE public.invoices SET emailed_at = now() WHERE id = p_id AND emailed_at IS NULL;
  ELSIF p_kind = 'credit_note' THEN
    UPDATE public.credit_notes SET emailed_at = now() WHERE id = p_id AND emailed_at IS NULL;
  ELSE
    RETURN false;
  END IF;
  RETURN FOUND;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.invoice_mark_emailed(text, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.invoice_mark_emailed(text, uuid) TO app_service;
--> statement-breakpoint

-- The buyer's copy of a credit note, after the signed link was checked (/credit-note/<token>).
CREATE FUNCTION app.get_credit_note(p_id uuid)
RETURNS TABLE (id uuid, number text, issued_at timestamptz, invoice_number text, invoice_date timestamptz, reason text,
  seller jsonb, buyer jsonb, place_of_supply text, lines jsonb, currency text, taxable int, cgst int, sgst int, igst int,
  total int, cancelled_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT n.id, n.number, n.issued_at, n.invoice_number, n.invoice_date, n.reason, n.seller, n.buyer, n.place_of_supply, n.lines,
    n.currency, n.taxable, n.cgst, n.sgst, n.igst, n.total, n.cancelled_at
  FROM public.credit_notes n WHERE n.id = p_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.get_credit_note(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.get_credit_note(uuid) TO app_service;
