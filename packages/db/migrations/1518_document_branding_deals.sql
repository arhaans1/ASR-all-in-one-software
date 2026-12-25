ALTER TABLE "billing_documents" ADD COLUMN "deal_id" uuid;--> statement-breakpoint
ALTER TABLE "billing_settings" ADD COLUMN "signature_image_url" text;--> statement-breakpoint
ALTER TABLE "billing_settings" ADD COLUMN "stamp_image_url" text;--> statement-breakpoint
ALTER TABLE "billing_settings" ADD COLUMN "default_signer_name" text;--> statement-breakpoint
CREATE INDEX "billing_documents_deal_idx" ON "billing_documents" USING btree ("deal_id");--> statement-breakpoint
ALTER TABLE "billing_settings" ADD CONSTRAINT "billing_settings_signing_check" CHECK (("billing_settings"."signature_image_url" is null or ("billing_settings"."signature_image_url" ~* '^https://' and length("billing_settings"."signature_image_url") <= 1000)) and ("billing_settings"."stamp_image_url" is null or ("billing_settings"."stamp_image_url" ~* '^https://' and length("billing_settings"."stamp_image_url") <= 1000)) and ("billing_settings"."default_signer_name" is null or length("billing_settings"."default_signer_name") <= 120));
--> statement-breakpoint
-- Proposals & invoices: logo, saved signature and stamp, deals, PDF files and closer-safe rights (docs/DOCUMENTS.md).

-- The deal a document is for (its own account's); a deleted deal leaves the document.
ALTER TABLE public.billing_documents ADD CONSTRAINT billing_documents_deal_fk
  FOREIGN KEY (deal_id, sub_account_id) REFERENCES public.opportunities (id, sub_account_id) ON DELETE SET NULL (deal_id);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.billing_document_prepare()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  tp record;
  v_name text;
  v_state text;
  bs record;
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
  -- What a document is made into is for the same deal (also the paid invoice the database makes after an online payment).
  IF TG_OP = 'INSERT' AND NEW.deal_id IS NULL AND NEW.source_document_id IS NOT NULL THEN
    SELECT s.deal_id INTO NEW.deal_id FROM public.billing_documents s WHERE s.id = NEW.source_document_id AND s.sub_account_id = NEW.sub_account_id;
  END IF;
  IF TG_OP = 'INSERT' AND nullif(btrim(coalesce(NEW.number, '')), '') IS NULL THEN
    NEW.number := app.take_document_number(NEW.agency_id, NEW.sub_account_id, NEW.kind, NEW.gst_mode);
  END IF;
  NEW.number := btrim(NEW.number);
  IF TG_OP = 'INSERT' OR OLD.status = 'draft' OR NEW.seller = '{}'::jsonb THEN
    SELECT * INTO tp FROM public.tax_profiles WHERE sub_account_id = NEW.sub_account_id;
    SELECT name INTO v_name FROM public.sub_accounts WHERE id = NEW.sub_account_id;
    NEW.seller := jsonb_build_object('businessName', v_name, 'legalName', tp.legal_name, 'gstin', tp.gstin, 'address', tp.address,
      'stateCode', left(tp.gstin, 2), 'logoUrl', tp.logo_url);
    -- Agreements and proposals carry the business's saved signature, stamp and signatory, fixed once sent.
    IF NEW.kind IN ('contract', 'proposal') THEN
      SELECT signature_image_url, stamp_image_url, default_signer_name INTO bs FROM public.billing_settings WHERE sub_account_id = NEW.sub_account_id;
      NEW.seller := NEW.seller || jsonb_build_object('signatureUrl', bs.signature_image_url, 'stampUrl', bs.stamp_image_url, 'signerName', bs.default_signer_name);
    END IF;
  END IF;
  IF NEW.kind NOT IN ('proposal', 'estimate') AND jsonb_typeof(NEW.lines) = 'array'
     AND EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.lines) x WHERE x ? 'optional' OR x ? 'qtyEditable' OR x ? 'selected' OR x ? 'maxQty') THEN
    NEW.lines := app.document_chosen_lines(NEW.lines, NULL);
  END IF;
  v_state := NEW.seller ->> 'stateCode';
  NEW.place_of_supply := coalesce(NEW.place_of_supply, nullif(NEW.client ->> 'stateCode', ''), v_state);
  SELECT * INTO r FROM app.document_lines(NEW.lines, NEW.gst_mode, v_state, NEW.place_of_supply);
  NEW.lines := r.lines; NEW.subtotal := r.subtotal; NEW.cgst := r.cgst; NEW.sgst := r.sgst; NEW.igst := r.igst; NEW.total := r.total;
  RETURN NEW;
END; $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.document_json(d billing_documents, p_business text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE b record; v_seller jsonb := d.seller;
BEGIN
  -- Drafts, and documents sent before the logo was copied, show the account's logo of today.
  IF d.status = 'draft' OR nullif(v_seller ->> 'logoUrl', '') IS NULL THEN
    v_seller := v_seller || jsonb_build_object('logoUrl', (SELECT tp.logo_url FROM public.tax_profiles tp WHERE tp.sub_account_id = d.sub_account_id));
  END IF;
  IF d.status = 'draft' AND d.kind IN ('contract', 'proposal') THEN
    v_seller := v_seller || coalesce((SELECT jsonb_build_object('signatureUrl', s.signature_image_url, 'stampUrl', s.stamp_image_url, 'signerName', s.default_signer_name)
      FROM public.billing_settings s WHERE s.sub_account_id = d.sub_account_id), '{}'::jsonb);
  END IF;
  -- Someone in the account still has to countersign: the saved signature and stamp aren't on it until they do.
  IF d.countersign AND d.countersigned_at IS NULL THEN
    v_seller := v_seller - 'signatureUrl' - 'stampUrl' - 'signerName';
  END IF;
  SELECT * INTO b FROM public.billing_settings WHERE sub_account_id = d.sub_account_id;
  RETURN jsonb_build_object('id', d.id, 'kind', d.kind, 'number', d.number, 'title', d.title, 'status', d.status, 'client', d.client,
    'seller', v_seller, 'gstMode', d.gst_mode, 'placeOfSupply', d.place_of_supply, 'currency', d.currency, 'lines', d.lines,
    'subtotal', d.subtotal, 'cgst', d.cgst, 'sgst', d.sgst, 'igst', d.igst, 'total', d.total, 'issueDate', d.issue_date,
    'dueDate', d.due_date, 'body', d.body, 'notes', d.notes, 'terms', d.terms, 'requiresSignature', d.requires_signature,
    'paymentLink', d.payment_link, 'payOnline', app.document_payable(d), 'recurring', app.document_recurring(d), 'signerName', d.signer_name, 'signature', d.signature,
    'respondedAt', d.responded_at, 'declineReason', d.decline_reason, 'paidAt', d.paid_at, 'paymentMethod', d.payment_method,
    'amountPaid', CASE WHEN d.paid_at IS NOT NULL THEN coalesce(d.paid_amount, d.total) ELSE app.document_paid_so_far(d.id) END,
    'dueNow', app.document_due_now(d), 'schedule', app.document_schedule(d),
    'signing', app.document_signing(d),
    'fields', CASE WHEN d.kind <> 'invoice' THEN d.fields ELSE '[]'::jsonb END, 'fieldValues', d.field_values,
    'business', p_business, 'accentColor', (SELECT k.colors[1] FROM public.brand_kits k WHERE k.sub_account_id = d.sub_account_id),
    'bank', CASE WHEN d.show_bank_details AND b.sub_account_id IS NOT NULL AND (b.bank_account_number IS NOT NULL OR b.upi_id IS NOT NULL) THEN
      jsonb_build_object('accountName', b.bank_account_name, 'accountNumber', b.bank_account_number, 'ifsc', b.bank_ifsc,
        'bankName', b.bank_name, 'branch', b.bank_branch, 'upiId', b.upi_id, 'note', b.payment_note) END);
END; $function$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.document_countersign(p_sub_account_id uuid, p_id uuid, p_name text, p_signature text)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE d public.billing_documents; v_name text := btrim(coalesce(p_name, '')); v_signature text := p_signature; bs record;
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
  SELECT signature_image_url, stamp_image_url, default_signer_name INTO bs FROM public.billing_settings WHERE sub_account_id = p_sub_account_id;
  IF p_signature = 'saved' THEN
    -- The business's saved signature image and stamp (Document settings) in place of a drawn signature.
    v_signature := bs.signature_image_url;
    IF v_signature IS NULL THEN RAISE EXCEPTION 'there is no saved signature in Document settings' USING ERRCODE = '22023'; END IF;
    v_name := coalesce(nullif(v_name, ''), btrim(bs.default_signer_name), '');
    IF length(v_name) NOT BETWEEN 1 AND 120 THEN RAISE EXCEPTION 'a name and signature are needed' USING ERRCODE = '22023'; END IF;
  ELSIF NOT app.valid_signature(v_name, p_signature) THEN
    RAISE EXCEPTION 'a name and signature are needed' USING ERRCODE = '22023';
  END IF;
  UPDATE public.billing_documents SET countersigned_by = auth.uid(), countersigner_name = left(v_name, 120),
    countersignature = v_signature, countersigned_at = now(),
    seller = CASE WHEN p_signature = 'saved' THEN d.seller || jsonb_build_object('stampUrl', bs.stamp_image_url) ELSE d.seller END
  WHERE id = d.id;
  RETURN app.document_complete_signing(d.id);
END; $function$;
--> statement-breakpoint
-- A document as its client sees it, for its PDF, without marking it opened (document_public does). Server only: after
-- the person's own read of the document passed RLS, or for the email that carries it.
CREATE FUNCTION app.document_snapshot(p_id uuid) RETURNS jsonb
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT app.document_json(d, s.name) FROM public.billing_documents d
  JOIN public.sub_accounts s ON s.id = d.sub_account_id AND s.status = 'active' AND s.deleted_at IS NULL
  WHERE d.id = p_id;
$$;
--> statement-breakpoint
-- Lists a document's PDF on the email that carries it, while that email is still waiting to go.
CREATE FUNCTION app.document_email_file(p_message_id uuid, p_document_id uuid, p_file jsonb) RETURNS boolean
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.messages m SET attachments = jsonb_build_array(p_file)
  FROM public.billing_documents d
  WHERE m.id = p_message_id AND d.id = p_document_id AND m.sub_account_id = d.sub_account_id
    AND m.direction = 'outbound' AND m.channel = 'email' AND m.status = 'queued' AND m.attachments = '[]'::jsonb;
  RETURN FOUND;
END; $$;
--> statement-breakpoint
-- Which gateways the account has connected (no keys), for people who add products but can't open payment_accounts.
CREATE FUNCTION app.connected_gateways(p_sub_account_id uuid)
  RETURNS TABLE (provider text, test_mode boolean, has_webhook_secret boolean)
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT (app.has_module(p_sub_account_id, 'payments') OR app.can_manage_sub_account(p_sub_account_id)) THEN RETURN; END IF;
  RETURN QUERY SELECT pa.provider::text, pa.test_mode = 1, pa.has_webhook_secret FROM public.payment_accounts pa
    WHERE pa.sub_account_id = p_sub_account_id ORDER BY pa.created_at;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.document_snapshot(uuid), app.document_email_file(uuid, uuid, jsonb), app.connected_gateways(uuid) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.document_snapshot(uuid), app.document_email_file(uuid, uuid, jsonb) TO app_service;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.connected_gateways(uuid) TO authenticated;
--> statement-breakpoint
-- Sales closers (payments.manage): add and change products. Deleting one, and products that sell a client plan, stay
-- with admins (products_write). Gateways (payment_accounts) and the GST profile already need settings.edit.
CREATE POLICY products_insert_manage ON public.products FOR INSERT TO authenticated
  WITH CHECK (saas_plan_id IS NULL AND app.has_module(sub_account_id, 'payments') AND app.can(sub_account_id, 'payments.manage'));
--> statement-breakpoint
CREATE POLICY products_update_manage ON public.products FOR UPDATE TO authenticated
  USING (saas_plan_id IS NULL AND app.has_module(sub_account_id, 'payments') AND app.can(sub_account_id, 'payments.manage'))
  WITH CHECK (saas_plan_id IS NULL AND app.has_module(sub_account_id, 'payments') AND app.can(sub_account_id, 'payments.manage'));
--> statement-breakpoint
-- Document settings (bank details, UPI, numbering, saved signature and stamp) are admins' (settings.edit). Documents
-- still take their numbers: app.take_document_number runs as the database.
DROP POLICY billing_settings_insert ON public.billing_settings;
--> statement-breakpoint
DROP POLICY billing_settings_update ON public.billing_settings;
--> statement-breakpoint
CREATE POLICY billing_settings_insert ON public.billing_settings FOR INSERT TO authenticated
  WITH CHECK (app.has_module(sub_account_id, 'payments') AND app.can(sub_account_id, 'settings.edit'));
--> statement-breakpoint
CREATE POLICY billing_settings_update ON public.billing_settings FOR UPDATE TO authenticated
  USING (app.has_module(sub_account_id, 'payments') AND app.can(sub_account_id, 'settings.edit'))
  WITH CHECK (app.has_module(sub_account_id, 'payments') AND app.can(sub_account_id, 'settings.edit'));
--> statement-breakpoint
UPDATE public.permissions SET label = 'Products, proposals and invoices' WHERE key = 'payments.manage';
