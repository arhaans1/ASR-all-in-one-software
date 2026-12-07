-- Fields for the client (docs/DOCUMENTS.md "Fields for the client"): a proposal, estimate or contract can ask the client
-- to fill in a few fields (text, a longer answer, a date, a number, initials, a box to tick) when they accept or sign.
-- The definitions are on the document (and its templates); the answers are saved by the server, with the client's answer.

-- A list of field definitions is well formed: up to 20, each with a short unique id, a label, a type and required.
CREATE FUNCTION app.document_fields_valid(p_fields jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT jsonb_typeof(p_fields) = 'array' AND jsonb_array_length(p_fields) <= 20
    AND NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_fields) f
      WHERE jsonb_typeof(f) <> 'object'
        OR coalesce(f->>'id', '') !~ '^[a-z0-9]{1,12}$'
        OR length(btrim(coalesce(f->>'label', ''))) NOT BETWEEN 1 AND 80
        OR coalesce(f->>'type', '') NOT IN ('text', 'long_text', 'date', 'number', 'checkbox', 'initials')
        OR jsonb_typeof(f->'required') IS DISTINCT FROM 'boolean')
    AND (SELECT count(DISTINCT f->>'id') FROM jsonb_array_elements(p_fields) f) = jsonb_array_length(p_fields);
$$;
--> statement-breakpoint
-- Used by the CHECK constraints below, so whoever writes documents or templates (people, the app's server steps) runs it.
REVOKE ALL ON FUNCTION app.document_fields_valid(jsonb) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.document_fields_valid(jsonb) TO authenticated, app_service;
--> statement-breakpoint
ALTER TABLE public.billing_documents ADD CONSTRAINT billing_documents_fields_valid CHECK (app.document_fields_valid(fields));
--> statement-breakpoint
ALTER TABLE public.billing_document_templates ADD CONSTRAINT billing_document_templates_fields_valid CHECK (app.document_fields_valid(fields));
--> statement-breakpoint

-- One answer, cleaned up: trimmed text, a real date, a plain number, initials (letters, dots and spaces), or true for a
-- ticked box (true, or "true" as a form sends it). NULL when it's empty or not a valid answer for the field's type.
CREATE FUNCTION app.document_field_value(p_type text, p_value jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE v text;
BEGIN
  IF p_type = 'checkbox' THEN
    RETURN CASE WHEN p_value IN ('true'::jsonb, '"true"'::jsonb) THEN 'true'::jsonb END;
  END IF;
  IF jsonb_typeof(p_value) IS DISTINCT FROM 'string' THEN RETURN NULL; END IF;
  v := btrim(p_value #>> '{}');
  IF v = '' THEN RETURN NULL; END IF;
  IF p_type = 'text' AND length(v) <= 500 THEN RETURN to_jsonb(v);
  ELSIF p_type = 'long_text' AND length(v) <= 5000 THEN RETURN to_jsonb(v);
  ELSIF p_type = 'initials' AND v ~ '^[[:alpha:]. ]{1,10}$' THEN RETURN to_jsonb(upper(v));
  ELSIF p_type = 'number' AND v ~ '^-?[0-9]{1,15}(\.[0-9]{1,6})?$' THEN RETURN to_jsonb(v);
  ELSIF p_type = 'date' AND v ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
    BEGIN
      RETURN to_jsonb(to_char(v::date, 'YYYY-MM-DD'));
    EXCEPTION WHEN others THEN RETURN NULL;
    END;
  END IF;
  RETURN NULL;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.document_field_value(text, jsonb) FROM public, anon, authenticated;
--> statement-breakpoint

-- Saves the client's answers before they accept or sign (in the same transaction as app.document_respond). Only while
-- the document is out and the client hasn't answered; each required field needs a valid answer.
CREATE FUNCTION app.document_fill(p_id uuid, p_values jsonb) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  d public.billing_documents;
  f jsonb;
  v jsonb;
  v_out jsonb := '{}'::jsonb;
BEGIN
  SELECT * INTO d FROM public.billing_documents WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR d.status NOT IN ('sent', 'viewed') OR d.kind = 'invoice' THEN
    RAISE EXCEPTION 'this document can''t be answered' USING ERRCODE = '55000';
  END IF;
  IF d.signature IS NOT NULL THEN
    RAISE EXCEPTION 'you''ve already signed it; it''s waiting for the others' USING ERRCODE = '55000';
  END IF;
  IF jsonb_array_length(d.fields) = 0 THEN RETURN; END IF;
  IF p_values IS NOT NULL AND jsonb_typeof(p_values) <> 'object' THEN
    RAISE EXCEPTION 'fill in the fields' USING ERRCODE = '22023';
  END IF;
  FOR f IN SELECT x FROM jsonb_array_elements(d.fields) x LOOP
    v := app.document_field_value(f->>'type', coalesce(p_values, '{}'::jsonb) -> (f->>'id'));
    IF v IS NULL THEN
      IF (f->>'required')::boolean THEN
        RAISE EXCEPTION '%', CASE WHEN f->>'type' = 'checkbox' THEN 'tick "' || (f->>'label') || '"'
          ELSE 'fill in "' || (f->>'label') || '"' END USING ERRCODE = '22023';
      END IF;
    ELSE
      v_out := v_out || jsonb_build_object(f->>'id', v);
    END IF;
  END LOOP;
  UPDATE public.billing_documents SET field_values = v_out WHERE id = d.id;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.document_fill(uuid, jsonb) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.document_fill(uuid, jsonb) TO app_service;
--> statement-breakpoint

-- Once the client has answered (or anyone has signed) the fields and answers stay as they were; sending a declined
-- document again clears the answers, like the signatures.
CREATE FUNCTION app.billing_document_fields_guard() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF OLD.status = 'declined' AND NEW.status IN ('sent', 'viewed') THEN
    NEW.field_values := '{}'::jsonb;
    RETURN NEW;
  END IF;
  IF (NEW.fields IS DISTINCT FROM OLD.fields OR NEW.field_values IS DISTINCT FROM OLD.field_values)
     AND (OLD.status IN ('accepted', 'signed', 'paid') OR (OLD.status IN ('sent', 'viewed') AND app.document_has_signatures(OLD))) THEN
    RAISE EXCEPTION 'the client has answered, so the fields can no longer be changed' USING ERRCODE = '55000';
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.billing_document_fields_guard() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER billing_document_fields_guard BEFORE UPDATE ON public.billing_documents
  FOR EACH ROW EXECUTE FUNCTION app.billing_document_fields_guard();
--> statement-breakpoint

-- The client's copy as JSON (replaces 0609's version): now with the fields and the client's answers.
CREATE OR REPLACE FUNCTION app.document_json(d public.billing_documents, p_business text) RETURNS jsonb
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
    'fields', CASE WHEN d.kind <> 'invoice' THEN d.fields ELSE '[]'::jsonb END, 'fieldValues', d.field_values,
    'business', p_business,
    'bank', CASE WHEN d.show_bank_details AND b.sub_account_id IS NOT NULL AND (b.bank_account_number IS NOT NULL OR b.upi_id IS NOT NULL) THEN
      jsonb_build_object('accountName', b.bank_account_name, 'accountNumber', b.bank_account_number, 'ifsc', b.bank_ifsc,
        'bankName', b.bank_name, 'branch', b.bank_branch, 'upiId', b.upi_id, 'note', b.payment_note) END);
END; $$;
