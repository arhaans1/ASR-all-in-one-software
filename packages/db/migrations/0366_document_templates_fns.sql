-- Document templates (docs/DOCUMENTS.md "Templates"): reusable proposals, estimates, contracts and invoices. Payments
-- users read them; people with payments.manage add, change and remove them (the same rule as documents).
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.billing_document_templates FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.billing_document_templates FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
ALTER TABLE public.billing_document_templates ALTER COLUMN created_by SET DEFAULT auth.uid();
--> statement-breakpoint
ALTER TABLE public.billing_document_templates ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY billing_document_templates_select ON public.billing_document_templates FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'payments'));
--> statement-breakpoint
CREATE POLICY billing_document_templates_insert ON public.billing_document_templates FOR INSERT TO authenticated
  WITH CHECK (app.has_module(sub_account_id, 'payments') AND app.can(sub_account_id, 'payments.manage'));
--> statement-breakpoint
CREATE POLICY billing_document_templates_update ON public.billing_document_templates FOR UPDATE TO authenticated
  USING (app.has_module(sub_account_id, 'payments') AND app.can(sub_account_id, 'payments.manage'))
  WITH CHECK (app.has_module(sub_account_id, 'payments') AND app.can(sub_account_id, 'payments.manage'));
--> statement-breakpoint
CREATE POLICY billing_document_templates_delete ON public.billing_document_templates FOR DELETE TO authenticated
  USING (app.has_module(sub_account_id, 'payments') AND app.can(sub_account_id, 'payments.manage'));
--> statement-breakpoint
REVOKE ALL ON public.billing_document_templates FROM anon;
--> statement-breakpoint
REVOKE TRUNCATE ON public.billing_document_templates FROM authenticated;
--> statement-breakpoint

-- A template's schedule: percents above 0 and below 100 that add up to 100, days after the document's date (0 to 365)
-- in order, labels up to 60 characters.
CREATE FUNCTION app.billing_document_template_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_total numeric := 0; v_prev int; e jsonb;
BEGIN
  IF NEW.payment_schedule IS NOT NULL THEN
    FOR e IN SELECT x FROM jsonb_array_elements(NEW.payment_schedule) x LOOP
      IF jsonb_typeof(e) <> 'object' OR jsonb_typeof(e -> 'percent') <> 'number' OR jsonb_typeof(e -> 'days') <> 'number'
         OR (e ->> 'percent')::numeric <= 0 OR (e ->> 'percent')::numeric >= 100
         OR (e ->> 'days')::numeric <> trunc((e ->> 'days')::numeric) OR (e ->> 'days')::numeric NOT BETWEEN 0 AND 365
         OR length(coalesce(e ->> 'label', '')) > 60 OR (v_prev IS NOT NULL AND (e ->> 'days')::int < v_prev) THEN
        RAISE EXCEPTION 'check the payment schedule' USING ERRCODE = '22023';
      END IF;
      v_prev := (e ->> 'days')::int;
      v_total := v_total + (e ->> 'percent')::numeric;
    END LOOP;
    IF v_total <> 100 THEN RAISE EXCEPTION 'check the payment schedule' USING ERRCODE = '22023'; END IF;
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.billing_document_template_check() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER schedule_check BEFORE INSERT OR UPDATE ON public.billing_document_templates FOR EACH ROW EXECUTE FUNCTION app.billing_document_template_check();
