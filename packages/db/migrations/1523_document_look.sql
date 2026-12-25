ALTER TABLE "billing_document_templates" ADD COLUMN "style" text;--> statement-breakpoint
ALTER TABLE "billing_document_templates" ADD COLUMN "accent_color" text;--> statement-breakpoint
ALTER TABLE "billing_document_templates" ADD COLUMN "subtitle" text;--> statement-breakpoint
ALTER TABLE "billing_document_templates" ADD COLUMN "header_location" text;--> statement-breakpoint
ALTER TABLE "billing_documents" ADD COLUMN "style" text;--> statement-breakpoint
ALTER TABLE "billing_documents" ADD COLUMN "accent_color" text;--> statement-breakpoint
ALTER TABLE "billing_documents" ADD COLUMN "subtitle" text;--> statement-breakpoint
ALTER TABLE "billing_documents" ADD COLUMN "header_location" text;--> statement-breakpoint
ALTER TABLE "billing_settings" ADD COLUMN "style" text;--> statement-breakpoint
ALTER TABLE "billing_settings" ADD COLUMN "accent_color" text;--> statement-breakpoint
ALTER TABLE "billing_settings" ADD COLUMN "subtitle" text DEFAULT 'for {{contact.name}}';--> statement-breakpoint
ALTER TABLE "billing_settings" ADD COLUMN "header_location" text;--> statement-breakpoint
ALTER TABLE "billing_document_templates" ADD CONSTRAINT "billing_document_templates_look_check" CHECK (("billing_document_templates"."style" is null or "billing_document_templates"."style" in ('editorial', 'classic')) and ("billing_document_templates"."accent_color" is null or "billing_document_templates"."accent_color" ~ '^#[0-9a-f]{6}$') and length("billing_document_templates"."subtitle") <= 200 and length("billing_document_templates"."header_location") <= 100);--> statement-breakpoint
ALTER TABLE "billing_documents" ADD CONSTRAINT "billing_documents_look_check" CHECK (("billing_documents"."style" is null or "billing_documents"."style" in ('editorial', 'classic')) and ("billing_documents"."accent_color" is null or "billing_documents"."accent_color" ~ '^#[0-9a-f]{6}$') and length("billing_documents"."subtitle") <= 200 and length("billing_documents"."header_location") <= 100);--> statement-breakpoint
ALTER TABLE "billing_settings" ADD CONSTRAINT "billing_settings_look_check" CHECK (("billing_settings"."style" is null or "billing_settings"."style" in ('editorial', 'classic')) and ("billing_settings"."accent_color" is null or "billing_settings"."accent_color" ~ '^#[0-9a-f]{6}$') and length("billing_settings"."subtitle") <= 200 and length("billing_settings"."header_location") <= 100);
--> statement-breakpoint
-- How documents look (docs/DOCUMENTS.md "Styles"): style, colour and city resolve document, then Document settings, then
-- the Brand Kit's colour and the kind's style. core/documents.ts getDocument does the same for the team.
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
    'business', p_business, 'subtitle', d.subtitle,
    'style', coalesce(d.style, b.style, CASE WHEN d.kind IN ('proposal', 'contract') THEN 'editorial' ELSE 'classic' END),
    'accentColor', coalesce(d.accent_color, b.accent_color, (SELECT k.colors[1] FROM public.brand_kits k WHERE k.sub_account_id = d.sub_account_id)),
    'headerLocation', coalesce(d.header_location, b.header_location),
    'bank', CASE WHEN d.show_bank_details AND b.sub_account_id IS NOT NULL AND (b.bank_account_number IS NOT NULL OR b.upi_id IS NOT NULL) THEN
      jsonb_build_object('accountName', b.bank_account_name, 'accountNumber', b.bank_account_number, 'ifsc', b.bank_ifsc,
        'bankName', b.bank_name, 'branch', b.bank_branch, 'upiId', b.upi_id, 'note', b.payment_note) END);
END; $function$;
--> statement-breakpoint
-- Documents the database makes itself (a paid document's invoice, a recurring invoice), and converted ones, keep the look
-- of the document or template they come from.
CREATE FUNCTION app.billing_document_look() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v record;
BEGIN
  IF NEW.style IS NOT NULL OR NEW.accent_color IS NOT NULL OR NEW.header_location IS NOT NULL THEN RETURN NEW; END IF;
  IF NEW.source_document_id IS NOT NULL THEN
    SELECT s.style, s.accent_color, s.header_location INTO v FROM public.billing_documents s
    WHERE s.id = NEW.source_document_id AND s.sub_account_id = NEW.sub_account_id;
  ELSIF NEW.recurring_id IS NOT NULL THEN
    SELECT t.style, t.accent_color, t.header_location INTO v FROM public.billing_recurring_invoices r
    JOIN public.billing_document_templates t ON t.id = r.template_id AND t.sub_account_id = r.sub_account_id
    WHERE r.id = NEW.recurring_id AND r.sub_account_id = NEW.sub_account_id;
  ELSE RETURN NEW;
  END IF;
  IF FOUND THEN
    NEW.style := v.style;
    NEW.accent_color := v.accent_color;
    NEW.header_location := v.header_location;
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.billing_document_look() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER billing_document_look BEFORE INSERT ON public.billing_documents FOR EACH ROW EXECUTE FUNCTION app.billing_document_look();
