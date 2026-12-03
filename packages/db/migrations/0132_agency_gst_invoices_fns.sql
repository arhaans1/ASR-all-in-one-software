-- GST invoices for agency billing (docs/PAYMENTS.md "GST invoices"): ASR's tax invoice for every
-- plan charge (ASR/2026-27/0001), billed to the agency with the state and GSTIN asked at checkout.

-- ASR's own GST details: only the platform owner reads or changes them.
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.platform_tax_profile FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
ALTER TABLE public.platform_tax_profile ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.platform_tax_profile FROM anon;
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON public.platform_tax_profile FROM authenticated;
--> statement-breakpoint
CREATE POLICY platform_tax_profile_select ON public.platform_tax_profile FOR SELECT TO authenticated USING (app.is_platform_owner());
--> statement-breakpoint
CREATE POLICY platform_tax_profile_insert ON public.platform_tax_profile FOR INSERT TO authenticated WITH CHECK (app.is_platform_owner());
--> statement-breakpoint
CREATE POLICY platform_tax_profile_update ON public.platform_tax_profile FOR UPDATE TO authenticated
  USING (app.is_platform_owner()) WITH CHECK (app.is_platform_owner());
--> statement-breakpoint

-- The agency's billing details: its owners read and change them (asked when subscribing).
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.agency_billing_profiles FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE ON public.agency_billing_profiles FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.agency_billing_profiles ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.agency_billing_profiles FROM anon;
--> statement-breakpoint
REVOKE DELETE, TRUNCATE ON public.agency_billing_profiles FROM authenticated;
--> statement-breakpoint
CREATE POLICY agency_billing_profiles_select ON public.agency_billing_profiles FOR SELECT TO authenticated USING (app.is_agency_owner(agency_id));
--> statement-breakpoint
CREATE POLICY agency_billing_profiles_insert ON public.agency_billing_profiles FOR INSERT TO authenticated WITH CHECK (app.is_agency_owner(agency_id));
--> statement-breakpoint
CREATE POLICY agency_billing_profiles_update ON public.agency_billing_profiles FOR UPDATE TO authenticated
  USING (app.is_agency_owner(agency_id)) WITH CHECK (app.is_agency_owner(agency_id));
--> statement-breakpoint

-- ASR's invoices to agencies: the agency's owners see theirs, and the platform owner sees all of
-- them (ASR is the seller; these are ASR's own sales records for its GST returns). Only
-- app.issue_agency_invoice writes them.
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.agency_invoices FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE ON public.agency_invoices FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.agency_invoices ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.agency_invoices FROM anon;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.agency_invoices FROM authenticated;
--> statement-breakpoint
CREATE POLICY agency_invoices_select ON public.agency_invoices FOR SELECT TO authenticated
  USING (app.is_agency_owner(agency_id) OR app.is_platform_owner());
--> statement-breakpoint

-- Issues ASR's invoice for one plan charge, once per payment (after a verified billing webhook).
-- The charged amount includes GST. Place of supply is the agency's state: CGST + SGST when it's
-- ASR's own state, IGST otherwise. Needs ASR's GSTIN, legal name and address and an INR charge;
-- returns NULL (and never fails the webhook) when it can't issue one.
CREATE FUNCTION app.issue_agency_invoice(p_provider text, p_subscription_id text, p_payment_id text, p_amount int, p_currency text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  s record;
  tp record;
  bp record;
  a record;
  v_id uuid;
  v_seller_state text;
  v_pos text;
  v_taxable int;
  v_tax int;
  v_cgst int := 0;
  v_sgst int := 0;
  v_igst int := 0;
  v_fy text;
  v_seq int;
  v_plan text;
BEGIN
  IF p_amount IS NULL OR p_amount <= 0 OR upper(coalesce(p_currency, '')) <> 'INR' OR length(p_payment_id) NOT BETWEEN 4 AND 200 THEN RETURN NULL; END IF;
  SELECT id INTO v_id FROM public.agency_invoices WHERE provider = p_provider AND provider_payment_id = p_payment_id;
  IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  SELECT * INTO s FROM public.agency_subscriptions WHERE provider = p_provider AND provider_subscription_id = p_subscription_id;
  IF NOT FOUND THEN RETURN NULL; END IF;

  BEGIN
    SELECT * INTO tp FROM public.platform_tax_profile WHERE id = 1 FOR UPDATE;
    IF NOT FOUND OR tp.gstin IS NULL OR nullif(trim(coalesce(tp.legal_name, '')), '') IS NULL OR nullif(trim(coalesce(tp.address, '')), '') IS NULL THEN
      RETURN NULL;
    END IF;
    SELECT id INTO v_id FROM public.agency_invoices WHERE provider = p_provider AND provider_payment_id = p_payment_id;
    IF v_id IS NOT NULL THEN RETURN v_id; END IF;

    SELECT * INTO bp FROM public.agency_billing_profiles WHERE agency_id = s.agency_id;
    SELECT name INTO a FROM public.agencies WHERE id = s.agency_id;
    v_seller_state := left(tp.gstin, 2);
    v_pos := coalesce(bp.state_code, v_seller_state);
    v_taxable := round(p_amount * 100.0 / (100 + tp.gst_rate))::int;
    v_tax := p_amount - v_taxable;
    IF v_pos = v_seller_state THEN
      v_cgst := v_tax / 2;
      v_sgst := v_tax - v_cgst;
    ELSE
      v_igst := v_tax;
    END IF;
    v_plan := initcap(s.plan);
    v_fy := app.fy_label(now());
    SELECT coalesce(max(i.seq), 0) + 1 INTO v_seq FROM public.agency_invoices i WHERE i.fy = v_fy;

    INSERT INTO public.agency_invoices (agency_id, number, fy, seq, provider, provider_payment_id, plan, seller, buyer, place_of_supply, lines,
      currency, taxable, cgst, sgst, igst, total)
    VALUES (s.agency_id, tp.invoice_prefix || '/' || v_fy || '/' || lpad(v_seq::text, 4, '0'), v_fy, v_seq, p_provider, p_payment_id, s.plan,
      jsonb_build_object('legalName', tp.legal_name, 'gstin', tp.gstin, 'address', tp.address, 'stateCode', v_seller_state, 'businessName', 'ASR All-in-One'),
      jsonb_build_object('name', coalesce(bp.legal_name, a.name), 'gstin', bp.gstin, 'stateCode', bp.state_code, 'address', bp.address),
      v_pos,
      jsonb_build_array(jsonb_build_object('name', 'ASR All-in-One ' || v_plan || ' plan (subscription)', 'hsnSac', tp.hsn_sac, 'rate', tp.gst_rate,
        'taxable', v_taxable, 'cgst', v_cgst, 'sgst', v_sgst, 'igst', v_igst, 'total', p_amount)),
      'INR', v_taxable, v_cgst, v_sgst, v_igst, p_amount)
    RETURNING id INTO v_id;
    RETURN v_id;
  EXCEPTION WHEN others THEN
    RAISE WARNING 'agency invoice for payment % not issued: %', p_payment_id, SQLERRM;
    RETURN NULL;
  END;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.issue_agency_invoice(text, text, text, int, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.issue_agency_invoice(text, text, text, int, text) TO app_service;
