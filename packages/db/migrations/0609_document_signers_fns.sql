-- More signers and countersigning (docs/DOCUMENTS.md "More signers and countersigning"). A document that asks for a
-- signature can also need other contacts' signatures (billing_document_signers, each signing on their own link) and the
-- account's own (countersign, by someone with payments.manage in the app). It turns Signed / Accepted only once
-- everyone has signed; until then it stays Sent / Viewed, and nothing on it can change once anyone has signed.

-- The contact: cleared (only that column) when it's deleted; the signer keeps the name.
ALTER TABLE public.billing_document_signers ADD CONSTRAINT billing_document_signers_contact_fk FOREIGN KEY (contact_id, sub_account_id)
  REFERENCES public.contacts (id, sub_account_id) ON DELETE SET NULL (contact_id);
--> statement-breakpoint

-- Whether anyone has signed a document that's out with its signers (the client, another signer, or the account).
CREATE FUNCTION app.document_has_signatures(d public.billing_documents) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT d.signature IS NOT NULL OR d.countersigned_at IS NOT NULL
    OR EXISTS (SELECT 1 FROM public.billing_document_signers s WHERE s.document_id = d.id AND s.signed_at IS NOT NULL);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.document_has_signatures(public.billing_documents) FROM public, anon, authenticated;
--> statement-breakpoint

-- Signers can be added or removed while the document is a draft, declined, or out with nobody's signature on it yet.
CREATE FUNCTION app.document_signers_editable(p_document_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.billing_documents d WHERE d.id = p_document_id
    AND (d.status IN ('draft', 'declined') OR (d.status IN ('sent', 'viewed') AND NOT app.document_has_signatures(d))));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.document_signers_editable(uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.document_signers_editable(uuid) TO authenticated;
--> statement-breakpoint

ALTER TABLE public.billing_document_signers ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY billing_document_signers_select ON public.billing_document_signers FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'payments'));
--> statement-breakpoint
-- The team adds signers unsigned; only the server's link functions sign.
CREATE POLICY billing_document_signers_insert ON public.billing_document_signers FOR INSERT TO authenticated
  WITH CHECK (app.has_module(sub_account_id, 'payments') AND app.can(sub_account_id, 'payments.manage')
    AND signed_at IS NULL AND signature IS NULL AND signer_name IS NULL AND signer_ip IS NULL
    AND app.document_signers_editable(document_id));
--> statement-breakpoint
CREATE POLICY billing_document_signers_delete ON public.billing_document_signers FOR DELETE TO authenticated
  USING (app.has_module(sub_account_id, 'payments') AND app.can(sub_account_id, 'payments.manage') AND app.document_signers_editable(document_id));
--> statement-breakpoint
REVOKE ALL ON public.billing_document_signers FROM anon;
--> statement-breakpoint
REVOKE UPDATE ON public.billing_document_signers FROM authenticated;
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.billing_document_signers FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.billing_document_signers FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint

-- At most 5 more signers per document.
CREATE FUNCTION app.billing_document_signer_limit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM 1 FROM public.billing_documents WHERE id = NEW.document_id FOR UPDATE;
  IF (SELECT count(*) FROM public.billing_document_signers WHERE document_id = NEW.document_id) >= 5 THEN
    RAISE EXCEPTION 'up to 5 more signers' USING ERRCODE = '54000';
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.billing_document_signer_limit() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER billing_document_signer_limit BEFORE INSERT ON public.billing_document_signers
  FOR EACH ROW EXECUTE FUNCTION app.billing_document_signer_limit();
--> statement-breakpoint

-- Once anyone has signed, what they signed stays as it is (and so does who signs). Sending a declined document again
-- starts the signing over: everyone's signature is cleared.
CREATE FUNCTION app.billing_document_signing_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF OLD.status IN ('sent', 'viewed') AND NEW.status IN ('sent', 'viewed') AND app.document_has_signatures(OLD)
     AND (NEW.lines IS DISTINCT FROM OLD.lines OR NEW.client IS DISTINCT FROM OLD.client OR NEW.gst_mode IS DISTINCT FROM OLD.gst_mode
       OR NEW.place_of_supply IS DISTINCT FROM OLD.place_of_supply OR NEW.body IS DISTINCT FROM OLD.body
       OR NEW.terms IS DISTINCT FROM OLD.terms OR NEW.number IS DISTINCT FROM OLD.number OR NEW.currency IS DISTINCT FROM OLD.currency
       OR NEW.requires_signature IS DISTINCT FROM OLD.requires_signature OR NEW.countersign IS DISTINCT FROM OLD.countersign) THEN
    RAISE EXCEPTION 'someone has signed it, so it can no longer be changed' USING ERRCODE = '55000';
  END IF;
  IF OLD.status = 'declined' AND NEW.status IN ('sent', 'viewed') THEN
    NEW.signer_name := NULL; NEW.signature := NULL; NEW.signer_ip := NULL;
    NEW.countersigned_by := NULL; NEW.countersigner_name := NULL; NEW.countersignature := NULL; NEW.countersigned_at := NULL;
    UPDATE public.billing_document_signers SET signed_at = NULL, signer_name = NULL, signature = NULL, signer_ip = NULL
    WHERE document_id = OLD.id AND signed_at IS NOT NULL;
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.billing_document_signing_guard() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER billing_document_signing_guard BEFORE UPDATE ON public.billing_documents
  FOR EACH ROW EXECUTE FUNCTION app.billing_document_signing_guard();
--> statement-breakpoint

-- Whether a document needs more than the client's signature.
CREATE FUNCTION app.document_multi_sign(d public.billing_documents) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT d.requires_signature AND (d.countersign OR EXISTS (SELECT 1 FROM public.billing_document_signers s WHERE s.document_id = d.id));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.document_multi_sign(public.billing_documents) FROM public, anon, authenticated;
--> statement-breakpoint

-- A name and a signature as drawn on the page: "signature:v1:" and an SVG path.
CREATE FUNCTION app.valid_signature(p_name text, p_signature text) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT length(btrim(coalesce(p_name, ''))) BETWEEN 1 AND 120 AND p_signature IS NOT NULL AND length(p_signature) <= 4800
    AND p_signature ~ '^signature:v1:(M\d{1,3},\d{1,3}(L\d{1,3},\d{1,3})*)+$';
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.valid_signature(text, text) FROM public, anon, authenticated;
--> statement-breakpoint

-- Finishes the signing once everyone has signed: the document turns Signed (contracts) or Accepted, dated now, and the
-- contact gets a note. Returns the status, or 'waiting' while someone still has to sign.
CREATE FUNCTION app.document_complete_signing(p_id uuid) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE d public.billing_documents; v_status text;
BEGIN
  SELECT * INTO d FROM public.billing_documents WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF d.status NOT IN ('sent', 'viewed') THEN RETURN d.status; END IF;
  IF d.signature IS NULL OR (d.countersign AND d.countersigned_at IS NULL)
     OR EXISTS (SELECT 1 FROM public.billing_document_signers s WHERE s.document_id = d.id AND s.signed_at IS NULL) THEN
    RETURN 'waiting';
  END IF;
  v_status := CASE WHEN d.kind = 'contract' THEN 'signed' ELSE 'accepted' END;
  UPDATE public.billing_documents SET status = v_status, responded_at = now(), decline_reason = NULL WHERE id = d.id;
  IF d.contact_id IS NOT NULL THEN
    INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
    VALUES (d.agency_id, d.sub_account_id, d.contact_id, initcap(d.kind) || ' ' || d.number || ' ' || v_status || ': everyone has signed');
  END IF;
  RETURN v_status;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.document_complete_signing(uuid) FROM public, anon, authenticated;
--> statement-breakpoint

-- The client answers (replaces 0369's version). With more signers or a countersignature, their acceptance and signature
-- are saved and the document waits for the others (returns 'waiting'); once they've signed they can't answer again.
CREATE OR REPLACE FUNCTION app.document_respond(p_id uuid, p_accept boolean, p_name text, p_signature text, p_ip text, p_reason text, p_choices jsonb)
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  d public.billing_documents;
  v_name text := btrim(coalesce(p_name, ''));
  v_status text;
  v_label text;
  v_lines jsonb;
BEGIN
  SELECT * INTO d FROM public.billing_documents WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR d.status NOT IN ('sent', 'viewed') OR d.kind = 'invoice' THEN
    RAISE EXCEPTION 'this document can''t be answered' USING ERRCODE = '55000';
  END IF;
  IF d.signature IS NOT NULL THEN
    RAISE EXCEPTION 'you''ve already signed it; it''s waiting for the others' USING ERRCODE = '55000';
  END IF;
  v_label := initcap(d.kind) || ' ' || d.number;
  IF p_accept THEN
    IF d.due_date IS NOT NULL AND d.kind <> 'contract' AND d.due_date < (now() AT TIME ZONE 'Asia/Kolkata')::date THEN
      RAISE EXCEPTION 'this document has expired' USING ERRCODE = '55000';
    END IF;
    IF d.requires_signature AND NOT app.valid_signature(v_name, p_signature) THEN
      RAISE EXCEPTION 'a name and signature are needed' USING ERRCODE = '22023';
    END IF;
    v_lines := d.lines;
    IF EXISTS (SELECT 1 FROM jsonb_array_elements(d.lines) x WHERE x ? 'optional' OR x ? 'qtyEditable') THEN
      v_lines := app.document_chosen_lines(d.lines, p_choices);
      IF jsonb_array_length(v_lines) = 0 THEN RAISE EXCEPTION 'pick at least one item' USING ERRCODE = '22023'; END IF;
    END IF;
    IF app.document_multi_sign(d) THEN
      UPDATE public.billing_documents SET viewed_at = coalesce(viewed_at, now()), signer_name = left(v_name, 120),
        signature = p_signature, signer_ip = left(p_ip, 64), decline_reason = NULL, lines = v_lines
      WHERE id = d.id;
      IF d.contact_id IS NOT NULL THEN
        INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
        VALUES (d.agency_id, d.sub_account_id, d.contact_id, v_label || ' signed by ' || v_name);
      END IF;
      RETURN app.document_complete_signing(d.id);
    END IF;
    v_status := CASE WHEN d.kind = 'contract' THEN 'signed' ELSE 'accepted' END;
    UPDATE public.billing_documents SET status = v_status, responded_at = now(), viewed_at = coalesce(viewed_at, now()),
      signer_name = nullif(left(v_name, 120), ''), signature = CASE WHEN d.requires_signature THEN p_signature END,
      signer_ip = left(p_ip, 64), decline_reason = NULL, lines = v_lines
    WHERE id = d.id;
  ELSE
    v_status := 'declined';
    UPDATE public.billing_documents SET status = v_status, responded_at = now(), viewed_at = coalesce(viewed_at, now()),
      decline_reason = nullif(left(btrim(coalesce(p_reason, '')), 1000), ''), signer_ip = left(p_ip, 64)
    WHERE id = d.id;
  END IF;
  IF d.contact_id IS NOT NULL THEN
    INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
    VALUES (d.agency_id, d.sub_account_id, d.contact_id,
      v_label || CASE v_status WHEN 'signed' THEN ' signed by ' || v_name WHEN 'accepted' THEN ' accepted' || coalesce(' by ' || nullif(v_name, ''), '')
        ELSE ' declined' || coalesce(': ' || nullif(btrim(coalesce(p_reason, '')), ''), '') END);
  END IF;
  RETURN v_status;
END; $$;
--> statement-breakpoint

-- Everyone who signs a document and who has so far (null when only the client signs, as before).
CREATE FUNCTION app.document_signing(d public.billing_documents) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN app.document_multi_sign(d) THEN jsonb_build_object(
    'clientSigned', d.signature IS NOT NULL,
    'signers', coalesce((SELECT jsonb_agg(jsonb_build_object('name', s.name, 'signedAt', s.signed_at, 'signerName', s.signer_name,
        'signature', s.signature) ORDER BY s.position, s.created_at)
      FROM public.billing_document_signers s WHERE s.document_id = d.id), '[]'::jsonb),
    'countersign', d.countersign,
    'countersignedAt', d.countersigned_at, 'countersignerName', d.countersigner_name, 'countersignature', d.countersignature) END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.document_signing(public.billing_documents) FROM public, anon, authenticated;
--> statement-breakpoint

-- The client's copy as JSON (what app.document_public returns, now with who else signs), without marking it opened.
CREATE FUNCTION app.document_json(d public.billing_documents, p_business text) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE b record;
BEGIN
  SELECT * INTO b FROM public.billing_settings WHERE sub_account_id = d.sub_account_id;
  RETURN jsonb_build_object('id', d.id, 'kind', d.kind, 'number', d.number, 'title', d.title, 'status', d.status, 'client', d.client,
    'seller', d.seller, 'gstMode', d.gst_mode, 'placeOfSupply', d.place_of_supply, 'currency', d.currency, 'lines', d.lines,
    'subtotal', d.subtotal, 'cgst', d.cgst, 'sgst', d.sgst, 'igst', d.igst, 'total', d.total, 'issueDate', d.issue_date,
    'dueDate', d.due_date, 'body', d.body, 'notes', d.notes, 'terms', d.terms, 'requiresSignature', d.requires_signature,
    'paymentLink', d.payment_link, 'payOnline', app.document_payable(d), 'recurring', app.document_recurring(d), 'signerName', d.signer_name, 'signature', d.signature,
    'respondedAt', d.responded_at, 'declineReason', d.decline_reason, 'paidAt', d.paid_at, 'paymentMethod', d.payment_method,
    'amountPaid', CASE WHEN d.paid_at IS NOT NULL THEN coalesce(d.paid_amount, d.total) ELSE app.document_paid_so_far(d.id) END,
    'dueNow', app.document_due_now(d), 'schedule', app.document_schedule(d),
    'signing', app.document_signing(d),
    'business', p_business,
    'bank', CASE WHEN d.show_bank_details AND b.sub_account_id IS NOT NULL AND (b.bank_account_number IS NOT NULL OR b.upi_id IS NOT NULL) THEN
      jsonb_build_object('accountName', b.bank_account_name, 'accountNumber', b.bank_account_number, 'ifsc', b.bank_ifsc,
        'bankName', b.bank_name, 'branch', b.bank_branch, 'upiId', b.upi_id, 'note', b.payment_note) END);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.document_json(public.billing_documents, text) FROM public, anon, authenticated;
--> statement-breakpoint

-- The client's copy (replaces 0362's version): the same, built by app.document_json.
CREATE OR REPLACE FUNCTION app.document_public(p_id uuid) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE d public.billing_documents; v_business text;
BEGIN
  SELECT * INTO d FROM public.billing_documents WHERE id = p_id AND status <> 'draft';
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT name INTO v_business FROM public.sub_accounts WHERE id = d.sub_account_id AND status = 'active';
  IF v_business IS NULL THEN RETURN NULL; END IF;
  IF d.status = 'sent' OR d.viewed_at IS NULL THEN
    UPDATE public.billing_documents SET viewed_at = coalesce(viewed_at, now()), status = CASE WHEN status = 'sent' THEN 'viewed' ELSE status END
    WHERE id = d.id RETURNING * INTO d;
  END IF;
  RETURN app.document_json(d, v_business);
END; $$;
--> statement-breakpoint

-- Another signer's page (server, after checking their signed link): the document (not marked opened: that's the
-- client's), who they are and whether they can sign now. With items the client picks, the client answers first.
CREATE FUNCTION app.document_signer_public(p_signer_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s public.billing_document_signers; d public.billing_documents; v_business text;
BEGIN
  SELECT * INTO s FROM public.billing_document_signers WHERE id = p_signer_id;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO d FROM public.billing_documents WHERE id = s.document_id AND status <> 'draft';
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT name INTO v_business FROM public.sub_accounts WHERE id = d.sub_account_id AND status = 'active';
  IF v_business IS NULL THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('doc', app.document_json(d, v_business),
    'signer', jsonb_build_object('name', s.name, 'signedAt', s.signed_at, 'signerName', s.signer_name,
      'canSign', s.signed_at IS NULL AND d.status IN ('sent', 'viewed') AND d.requires_signature,
      'waitingForClient', d.signature IS NULL
        AND EXISTS (SELECT 1 FROM jsonb_array_elements(d.lines) x WHERE x ? 'optional' OR x ? 'qtyEditable')));
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.document_signer_public(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.document_signer_public(uuid) TO app_service;
--> statement-breakpoint

-- Another signer signs or declines (server, after checking their signed link). Signing returns the document's status,
-- or 'waiting'; declining declines the document for everyone (the team can change it and send it again).
CREATE FUNCTION app.document_signer_respond(p_signer_id uuid, p_accept boolean, p_name text, p_signature text, p_ip text, p_reason text)
RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE s public.billing_document_signers; d public.billing_documents; v_name text := btrim(coalesce(p_name, '')); v_reason text;
BEGIN
  SELECT * INTO s FROM public.billing_document_signers WHERE id = p_signer_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'this link isn''t valid' USING ERRCODE = '55000'; END IF;
  SELECT * INTO d FROM public.billing_documents WHERE id = s.document_id FOR UPDATE;
  SELECT * INTO s FROM public.billing_document_signers WHERE id = p_signer_id FOR UPDATE;
  IF NOT FOUND OR d.status NOT IN ('sent', 'viewed') OR NOT d.requires_signature THEN
    RAISE EXCEPTION 'this document can''t be signed now' USING ERRCODE = '55000';
  END IF;
  IF s.signed_at IS NOT NULL THEN RAISE EXCEPTION 'you''ve already signed it' USING ERRCODE = '55000'; END IF;
  IF NOT p_accept THEN
    v_reason := nullif(left(btrim(coalesce(p_reason, '')), 900), '');
    UPDATE public.billing_documents SET status = 'declined', responded_at = now(),
      decline_reason = left(s.name || ' declined' || coalesce(': ' || v_reason, ''), 1000), signer_ip = left(p_ip, 64)
    WHERE id = d.id;
    IF d.contact_id IS NOT NULL THEN
      INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
      VALUES (d.agency_id, d.sub_account_id, d.contact_id, initcap(d.kind) || ' ' || d.number || ' declined by ' || s.name || coalesce(': ' || v_reason, ''));
    END IF;
    RETURN 'declined';
  END IF;
  IF d.signature IS NULL AND EXISTS (SELECT 1 FROM jsonb_array_elements(d.lines) x WHERE x ? 'optional' OR x ? 'qtyEditable') THEN
    RAISE EXCEPTION 'the client picks their items first, so please sign once they have' USING ERRCODE = '55000';
  END IF;
  IF NOT app.valid_signature(v_name, p_signature) THEN RAISE EXCEPTION 'a name and signature are needed' USING ERRCODE = '22023'; END IF;
  UPDATE public.billing_document_signers SET signed_at = now(), signer_name = left(v_name, 120), signature = p_signature, signer_ip = left(p_ip, 64)
  WHERE id = s.id;
  IF d.contact_id IS NOT NULL THEN
    INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
    VALUES (d.agency_id, d.sub_account_id, d.contact_id, initcap(d.kind) || ' ' || d.number || ' signed by ' || v_name || ' (' || s.name || ')');
  END IF;
  RETURN app.document_complete_signing(d.id);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.document_signer_respond(uuid, boolean, text, text, text, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.document_signer_respond(uuid, boolean, text, text, text, text) TO app_service;
--> statement-breakpoint

-- The account countersigns in the app (people with payments.manage), any time while the document is out. Returns the
-- status, or 'waiting' while others still have to sign.
CREATE FUNCTION app.document_countersign(p_sub_account_id uuid, p_id uuid, p_name text, p_signature text) RETURNS text
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE d public.billing_documents; v_name text := btrim(coalesce(p_name, ''));
BEGIN
  IF NOT (app.has_module(p_sub_account_id, 'payments') AND app.can(p_sub_account_id, 'payments.manage')) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO d FROM public.billing_documents WHERE id = p_id AND sub_account_id = p_sub_account_id FOR UPDATE;
  IF NOT FOUND OR d.status NOT IN ('sent', 'viewed') OR NOT d.countersign OR NOT d.requires_signature THEN
    RAISE EXCEPTION 'this document can''t be countersigned now' USING ERRCODE = '55000';
  END IF;
  IF d.countersigned_at IS NOT NULL THEN RAISE EXCEPTION 'it''s already countersigned' USING ERRCODE = '55000'; END IF;
  IF d.signature IS NULL AND EXISTS (SELECT 1 FROM jsonb_array_elements(d.lines) x WHERE x ? 'optional' OR x ? 'qtyEditable') THEN
    RAISE EXCEPTION 'the client picks their items first, so countersign once they have' USING ERRCODE = '55000';
  END IF;
  IF NOT app.valid_signature(v_name, p_signature) THEN RAISE EXCEPTION 'a name and signature are needed' USING ERRCODE = '22023'; END IF;
  UPDATE public.billing_documents SET countersigned_by = auth.uid(), countersigner_name = left(v_name, 120),
    countersignature = p_signature, countersigned_at = now()
  WHERE id = d.id;
  RETURN app.document_complete_signing(d.id);
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.document_countersign(uuid, uuid, text, text) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.document_countersign(uuid, uuid, text, text) TO authenticated;
