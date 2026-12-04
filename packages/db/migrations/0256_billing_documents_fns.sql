-- Proposals, estimates, contracts and invoices (docs/DOCUMENTS.md). Payments users see them; people with
-- payments.manage add, change and send them and change the settings. The database numbers them from the account's
-- series, copies the seller from the Business profile while a document is a draft, and works out each line's GST.

CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.billing_settings FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.billing_settings FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
ALTER TABLE public.billing_settings ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY billing_settings_select ON public.billing_settings FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'payments'));
--> statement-breakpoint
CREATE POLICY billing_settings_insert ON public.billing_settings FOR INSERT TO authenticated
  WITH CHECK (app.has_module(sub_account_id, 'payments') AND app.can(sub_account_id, 'payments.manage'));
--> statement-breakpoint
CREATE POLICY billing_settings_update ON public.billing_settings FOR UPDATE TO authenticated
  USING (app.has_module(sub_account_id, 'payments') AND app.can(sub_account_id, 'payments.manage'))
  WITH CHECK (app.has_module(sub_account_id, 'payments') AND app.can(sub_account_id, 'payments.manage'));
--> statement-breakpoint
REVOKE ALL ON public.billing_settings FROM anon;
--> statement-breakpoint

-- Contact, company and source document: cleared (only that column) when they're deleted.
ALTER TABLE public.billing_documents ADD CONSTRAINT billing_documents_contact_fk FOREIGN KEY (contact_id, sub_account_id)
  REFERENCES public.contacts (id, sub_account_id) ON DELETE SET NULL (contact_id);
--> statement-breakpoint
ALTER TABLE public.billing_documents ADD CONSTRAINT billing_documents_company_fk FOREIGN KEY (company_id, sub_account_id)
  REFERENCES public.companies (id, sub_account_id) ON DELETE SET NULL (company_id);
--> statement-breakpoint
ALTER TABLE public.billing_documents ADD CONSTRAINT billing_documents_source_fk FOREIGN KEY (source_document_id, sub_account_id)
  REFERENCES public.billing_documents (id, sub_account_id) ON DELETE SET NULL (source_document_id);
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.billing_documents FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.billing_documents FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
ALTER TABLE public.billing_documents ALTER COLUMN created_by SET DEFAULT auth.uid();
--> statement-breakpoint
ALTER TABLE public.billing_documents ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY billing_documents_select ON public.billing_documents FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'payments'));
--> statement-breakpoint
CREATE POLICY billing_documents_insert ON public.billing_documents FOR INSERT TO authenticated
  WITH CHECK (app.has_module(sub_account_id, 'payments') AND app.can(sub_account_id, 'payments.manage'));
--> statement-breakpoint
CREATE POLICY billing_documents_update ON public.billing_documents FOR UPDATE TO authenticated
  USING (app.has_module(sub_account_id, 'payments') AND app.can(sub_account_id, 'payments.manage'))
  WITH CHECK (app.has_module(sub_account_id, 'payments') AND app.can(sub_account_id, 'payments.manage'));
--> statement-breakpoint
-- Only drafts are deleted; anything sent is voided instead, so its number stays used.
CREATE POLICY billing_documents_delete ON public.billing_documents FOR DELETE TO authenticated
  USING (app.has_module(sub_account_id, 'payments') AND app.can(sub_account_id, 'payments.manage') AND status = 'draft');
--> statement-breakpoint
REVOKE ALL ON public.billing_documents FROM anon;
--> statement-breakpoint

-- The next number in a series: PREFIX + the next number (padded), skipping numbers already used (by hand).
CREATE FUNCTION app.take_document_number(p_agency_id uuid, p_sub_account_id uuid, p_kind text, p_gst_mode text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  s record;
  v_prefix text;
  v_n int;
  v_num text;
  v_series text := CASE WHEN p_kind = 'invoice' AND p_gst_mode = 'non_gst' THEN 'non_gst' ELSE p_kind END;
BEGIN
  INSERT INTO public.billing_settings (sub_account_id, agency_id) VALUES (p_sub_account_id, p_agency_id) ON CONFLICT (sub_account_id) DO NOTHING;
  SELECT * INTO s FROM public.billing_settings WHERE sub_account_id = p_sub_account_id FOR UPDATE;
  v_prefix := CASE v_series WHEN 'proposal' THEN s.proposal_prefix WHEN 'estimate' THEN s.estimate_prefix WHEN 'contract' THEN s.contract_prefix
    WHEN 'invoice' THEN s.invoice_prefix ELSE s.non_gst_prefix END;
  v_n := CASE v_series WHEN 'proposal' THEN s.proposal_next WHEN 'estimate' THEN s.estimate_next WHEN 'contract' THEN s.contract_next
    WHEN 'invoice' THEN s.invoice_next ELSE s.non_gst_next END;
  LOOP
    v_num := v_prefix || lpad(v_n::text, greatest(s.number_padding, length(v_n::text)), '0');
    EXIT WHEN NOT EXISTS (SELECT 1 FROM public.billing_documents d
      WHERE d.sub_account_id = p_sub_account_id AND d.kind = p_kind AND lower(d.number) = lower(v_num));
    v_n := v_n + 1;
  END LOOP;
  UPDATE public.billing_settings SET
    proposal_next = CASE WHEN v_series = 'proposal' THEN v_n + 1 ELSE proposal_next END,
    estimate_next = CASE WHEN v_series = 'estimate' THEN v_n + 1 ELSE estimate_next END,
    contract_next = CASE WHEN v_series = 'contract' THEN v_n + 1 ELSE contract_next END,
    invoice_next = CASE WHEN v_series = 'invoice' THEN v_n + 1 ELSE invoice_next END,
    non_gst_next = CASE WHEN v_series = 'non_gst' THEN v_n + 1 ELSE non_gst_next END
  WHERE sub_account_id = p_sub_account_id;
  RETURN v_num;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.take_document_number(uuid, uuid, text, text) FROM public, anon, authenticated;
--> statement-breakpoint

-- Each line's amount and GST, and the totals. GST documents: CGST + SGST when the place of supply is the seller's
-- state (or either is unknown), IGST otherwise. Non-GST documents: no tax.
CREATE FUNCTION app.document_lines(p_lines jsonb, p_gst_mode text, p_seller_state text, p_pos text)
RETURNS TABLE (lines jsonb, subtotal int, cgst int, sgst int, igst int, total int)
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  l jsonb;
  v_out jsonb := '[]'::jsonb;
  v_qty numeric;
  v_price bigint;
  v_rate int;
  v_amount bigint;
  v_tax bigint;
  v_c bigint;
  v_s bigint;
  v_i bigint;
  v_intra boolean := p_pos IS NULL OR p_seller_state IS NULL OR p_pos = p_seller_state;
  t_sub bigint := 0; t_c bigint := 0; t_s bigint := 0; t_i bigint := 0;
  v_name text;
  v_desc text;
  v_hsn text;
BEGIN
  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) > 100 THEN
    RAISE EXCEPTION 'invalid lines' USING ERRCODE = '22023';
  END IF;
  FOR l IN SELECT * FROM jsonb_array_elements(p_lines) LOOP
    v_name := btrim(coalesce(l ->> 'name', ''));
    v_desc := nullif(btrim(coalesce(l ->> 'description', '')), '');
    v_hsn := nullif(btrim(coalesce(l ->> 'hsnSac', '')), '');
    BEGIN
      v_qty := round((l ->> 'qty')::numeric, 3);
      v_price := (l ->> 'unitPrice')::bigint;
      v_rate := coalesce((l ->> 'rate')::int, 0);
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'invalid line' USING ERRCODE = '22023';
    END;
    IF length(v_name) NOT BETWEEN 1 AND 200 OR length(v_desc) > 2000 OR (v_hsn IS NOT NULL AND v_hsn !~ '^[0-9]{4,8}$')
       OR v_qty IS NULL OR v_qty <= 0 OR v_qty > 1000000 OR v_price IS NULL OR v_price < 0 OR v_price > 100000000000
       OR v_rate NOT BETWEEN 0 AND 40 THEN
      RAISE EXCEPTION 'invalid line' USING ERRCODE = '22023';
    END IF;
    IF p_gst_mode <> 'gst' THEN v_rate := 0; END IF;
    v_amount := round(v_qty * v_price);
    v_tax := round(v_amount * v_rate / 100.0);
    v_c := CASE WHEN v_intra THEN v_tax / 2 ELSE 0 END;
    v_s := CASE WHEN v_intra THEN v_tax - v_tax / 2 ELSE 0 END;
    v_i := CASE WHEN v_intra THEN 0 ELSE v_tax END;
    v_out := v_out || jsonb_build_object('productId', CASE WHEN (l ->> 'productId') ~ '^[0-9a-f-]{36}$' THEN l ->> 'productId' END,
      'name', v_name, 'description', v_desc, 'hsnSac', v_hsn, 'qty', v_qty, 'unitPrice', v_price, 'rate', v_rate,
      'amount', v_amount, 'cgst', v_c, 'sgst', v_s, 'igst', v_i, 'total', v_amount + v_tax);
    t_sub := t_sub + v_amount; t_c := t_c + v_c; t_s := t_s + v_s; t_i := t_i + v_i;
  END LOOP;
  IF t_sub + t_c + t_s + t_i > 2000000000 THEN RAISE EXCEPTION 'total too large' USING ERRCODE = '22023'; END IF;
  RETURN QUERY SELECT v_out, t_sub::int, t_c::int, t_s::int, t_i::int, (t_sub + t_c + t_s + t_i)::int;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.document_lines(jsonb, text, text, text) FROM public, anon, authenticated;
--> statement-breakpoint

-- Before a document is saved: its number (from the series when empty), the seller (while a draft), the place of
-- supply, the lines and totals. What the client agreed to (accepted, signed, paid) or a voided one can't be changed.
CREATE FUNCTION app.billing_document_prepare() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  tp record;
  v_name text;
  v_state text;
  r record;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.kind IS DISTINCT FROM OLD.kind OR NEW.sub_account_id IS DISTINCT FROM OLD.sub_account_id THEN
      RAISE EXCEPTION 'a document keeps its kind' USING ERRCODE = '22023';
    END IF;
    IF OLD.status IN ('accepted', 'signed', 'paid', 'void') AND (NEW.lines IS DISTINCT FROM OLD.lines OR NEW.client IS DISTINCT FROM OLD.client
       OR NEW.gst_mode IS DISTINCT FROM OLD.gst_mode OR NEW.place_of_supply IS DISTINCT FROM OLD.place_of_supply
       OR NEW.body IS DISTINCT FROM OLD.body OR NEW.terms IS DISTINCT FROM OLD.terms OR NEW.number IS DISTINCT FROM OLD.number
       OR NEW.currency IS DISTINCT FROM OLD.currency) THEN
      RAISE EXCEPTION 'this document can no longer be changed' USING ERRCODE = '55000';
    END IF;
    IF OLD.status = 'void' AND NEW.status <> 'void' THEN RAISE EXCEPTION 'a voided document stays void' USING ERRCODE = '55000'; END IF;
  END IF;
  IF NEW.kind = 'contract' THEN NEW.requires_signature := true; END IF;
  IF TG_OP = 'INSERT' AND nullif(btrim(coalesce(NEW.number, '')), '') IS NULL THEN
    NEW.number := app.take_document_number(NEW.agency_id, NEW.sub_account_id, NEW.kind, NEW.gst_mode);
  END IF;
  NEW.number := btrim(NEW.number);
  IF TG_OP = 'INSERT' OR OLD.status = 'draft' OR NEW.seller = '{}'::jsonb THEN
    SELECT * INTO tp FROM public.tax_profiles WHERE sub_account_id = NEW.sub_account_id;
    SELECT name INTO v_name FROM public.sub_accounts WHERE id = NEW.sub_account_id;
    NEW.seller := jsonb_build_object('businessName', v_name, 'legalName', tp.legal_name, 'gstin', tp.gstin, 'address', tp.address,
      'stateCode', left(tp.gstin, 2));
  END IF;
  v_state := NEW.seller ->> 'stateCode';
  NEW.place_of_supply := coalesce(NEW.place_of_supply, nullif(NEW.client ->> 'stateCode', ''), v_state);
  SELECT * INTO r FROM app.document_lines(NEW.lines, NEW.gst_mode, v_state, NEW.place_of_supply);
  NEW.lines := r.lines; NEW.subtotal := r.subtotal; NEW.cgst := r.cgst; NEW.sgst := r.sgst; NEW.igst := r.igst; NEW.total := r.total;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.billing_document_prepare() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER billing_document_prepare BEFORE INSERT OR UPDATE ON public.billing_documents
  FOR EACH ROW EXECUTE FUNCTION app.billing_document_prepare();
--> statement-breakpoint

-- Deleting the newest draft gives its number back, so a series stays without gaps.
CREATE FUNCTION app.billing_document_release_number() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE s record; v_series text := CASE WHEN OLD.kind = 'invoice' AND OLD.gst_mode = 'non_gst' THEN 'non_gst' ELSE OLD.kind END; v_prefix text; v_n int;
BEGIN
  SELECT * INTO s FROM public.billing_settings WHERE sub_account_id = OLD.sub_account_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  v_prefix := CASE v_series WHEN 'proposal' THEN s.proposal_prefix WHEN 'estimate' THEN s.estimate_prefix WHEN 'contract' THEN s.contract_prefix
    WHEN 'invoice' THEN s.invoice_prefix ELSE s.non_gst_prefix END;
  v_n := CASE v_series WHEN 'proposal' THEN s.proposal_next WHEN 'estimate' THEN s.estimate_next WHEN 'contract' THEN s.contract_next
    WHEN 'invoice' THEN s.invoice_next ELSE s.non_gst_next END - 1;
  IF v_n >= 1 AND lower(OLD.number) = lower(v_prefix || lpad(v_n::text, greatest(s.number_padding, length(v_n::text)), '0')) THEN
    UPDATE public.billing_settings SET
      proposal_next = CASE WHEN v_series = 'proposal' THEN v_n ELSE proposal_next END,
      estimate_next = CASE WHEN v_series = 'estimate' THEN v_n ELSE estimate_next END,
      contract_next = CASE WHEN v_series = 'contract' THEN v_n ELSE contract_next END,
      invoice_next = CASE WHEN v_series = 'invoice' THEN v_n ELSE invoice_next END,
      non_gst_next = CASE WHEN v_series = 'non_gst' THEN v_n ELSE non_gst_next END
    WHERE sub_account_id = OLD.sub_account_id;
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.billing_document_release_number() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER billing_document_release_number AFTER DELETE ON public.billing_documents
  FOR EACH ROW WHEN (OLD.status = 'draft') EXECUTE FUNCTION app.billing_document_release_number();
--> statement-breakpoint

-- Server (after checking the signed link): the client's copy, with the bank details when they're shown. Drafts aren't
-- shown. Opening it the first time marks it viewed.
CREATE FUNCTION app.document_public(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE d record; b record; v_business text;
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
    'paymentLink', d.payment_link, 'signerName', d.signer_name, 'signature', d.signature, 'respondedAt', d.responded_at,
    'declineReason', d.decline_reason, 'paidAt', d.paid_at, 'business', v_business,
    'bank', CASE WHEN d.show_bank_details AND b.sub_account_id IS NOT NULL AND (b.bank_account_number IS NOT NULL OR b.upi_id IS NOT NULL) THEN
      jsonb_build_object('accountName', b.bank_account_name, 'accountNumber', b.bank_account_number, 'ifsc', b.bank_ifsc,
        'bankName', b.bank_name, 'branch', b.bank_branch, 'upiId', b.upi_id, 'note', b.payment_note) END);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.document_public(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.document_public(uuid) TO app_service;
--> statement-breakpoint

-- Server (after checking the signed link): the client accepts (signs) or declines a proposal, estimate or contract.
-- A document that needs a signature takes the signer's name and drawn signature; one past its "valid until" date
-- can't be accepted. A note on the contact records it. Returns the new status.
CREATE FUNCTION app.document_respond(p_id uuid, p_accept boolean, p_name text, p_signature text, p_ip text, p_reason text)
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  d record;
  v_name text := btrim(coalesce(p_name, ''));
  v_status text;
  v_label text;
BEGIN
  SELECT * INTO d FROM public.billing_documents WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR d.status NOT IN ('sent', 'viewed') OR d.kind = 'invoice' THEN
    RAISE EXCEPTION 'this document can''t be answered' USING ERRCODE = '55000';
  END IF;
  IF p_accept THEN
    IF d.due_date IS NOT NULL AND d.kind <> 'contract' AND d.due_date < (now() AT TIME ZONE 'Asia/Kolkata')::date THEN
      RAISE EXCEPTION 'this document has expired' USING ERRCODE = '55000';
    END IF;
    IF d.requires_signature AND (length(v_name) NOT BETWEEN 1 AND 120 OR p_signature IS NULL OR length(p_signature) > 4800
       OR p_signature !~ '^signature:v1:(M\d{1,3},\d{1,3}(L\d{1,3},\d{1,3})*)+$') THEN
      RAISE EXCEPTION 'a name and signature are needed' USING ERRCODE = '22023';
    END IF;
    v_status := CASE WHEN d.kind = 'contract' THEN 'signed' ELSE 'accepted' END;
    UPDATE public.billing_documents SET status = v_status, responded_at = now(), viewed_at = coalesce(viewed_at, now()),
      signer_name = nullif(left(v_name, 120), ''), signature = CASE WHEN d.requires_signature THEN p_signature END,
      signer_ip = left(p_ip, 64), decline_reason = NULL
    WHERE id = d.id;
  ELSE
    v_status := 'declined';
    UPDATE public.billing_documents SET status = v_status, responded_at = now(), viewed_at = coalesce(viewed_at, now()),
      decline_reason = nullif(left(btrim(coalesce(p_reason, '')), 1000), ''), signer_ip = left(p_ip, 64)
    WHERE id = d.id;
  END IF;
  v_label := initcap(d.kind) || ' ' || d.number;
  IF d.contact_id IS NOT NULL THEN
    INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
    VALUES (d.agency_id, d.sub_account_id, d.contact_id,
      v_label || CASE v_status WHEN 'signed' THEN ' signed by ' || v_name WHEN 'accepted' THEN ' accepted' || coalesce(' by ' || nullif(v_name, ''), '')
        ELSE ' declined' || coalesce(': ' || nullif(btrim(coalesce(p_reason, '')), ''), '') END);
  END IF;
  RETURN v_status;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.document_respond(uuid, boolean, text, text, text, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.document_respond(uuid, boolean, text, text, text, text) TO app_service;
