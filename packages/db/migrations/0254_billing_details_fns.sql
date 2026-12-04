-- Client billing details (docs/PAYMENTS.md "Client billing details"): the team sends a contact a signed link to a hosted
-- form (company or billing name, GSTIN, billing address, state, PAN, billing email and phone). The server checks the
-- link's signature and expiry, then calls these with withService. Proposals, estimates, contracts and invoices
-- prefill the client from the contact and their company.

-- Server (after checking the signed link): what the form shows, prefilled from the contact and their company.
CREATE FUNCTION app.billing_details_form(p_contact_id uuid)
RETURNS TABLE (business text, first_name text, last_name text, email text, phone text, company_name text, gstin text, pan text,
  address text, state_code text, billing_email text, billing_phone text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT s.name, c.first_name, c.last_name, c.email, c.phone, coalesce(co.name, c.company_name), co.gstin, co.pan,
    co.address, co.state_code, co.email, co.phone
  FROM public.contacts c
  JOIN public.sub_accounts s ON s.id = c.sub_account_id AND s.status = 'active'
  LEFT JOIN public.companies co ON co.id = c.company_id
  WHERE c.id = p_contact_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.billing_details_form(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.billing_details_form(uuid) TO app_service;
--> statement-breakpoint

-- Server (after checking the signed link and the GSTIN's check digit): saves the details. The company of that name in
-- the account gets them (added when there's none) and the contact is linked to it. The contact's own email and phone
-- are filled only when blank (and the email isn't another contact's). A note on the contact records it.
CREATE FUNCTION app.billing_details_submit(p_contact_id uuid, p_data jsonb)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  c record;
  v_name text := btrim(coalesce(p_data ->> 'companyName', ''));
  v_gstin text := nullif(upper(regexp_replace(coalesce(p_data ->> 'gstin', ''), '\s', '', 'g')), '');
  v_pan text := nullif(upper(btrim(coalesce(p_data ->> 'pan', ''))), '');
  v_address text := btrim(coalesce(p_data ->> 'address', ''));
  v_state text := nullif(btrim(coalesce(p_data ->> 'stateCode', '')), '');
  v_email text := nullif(lower(btrim(coalesce(p_data ->> 'email', ''))), '');
  v_phone text := nullif(btrim(coalesce(p_data ->> 'phone', '')), '');
  v_company uuid;
BEGIN
  SELECT ct.* INTO c FROM public.contacts ct JOIN public.sub_accounts s ON s.id = ct.sub_account_id AND s.status = 'active'
  WHERE ct.id = p_contact_id FOR UPDATE OF ct;
  IF NOT FOUND THEN RAISE EXCEPTION 'contact not found' USING ERRCODE = 'P0002'; END IF;
  IF length(v_name) NOT BETWEEN 1 AND 200 OR length(v_address) NOT BETWEEN 1 AND 500
     OR v_state IS NULL OR v_state !~ '^[0-9]{2}$'
     OR (v_gstin IS NOT NULL AND (v_gstin !~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$' OR left(v_gstin, 2) <> v_state))
     OR (v_pan IS NOT NULL AND v_pan !~ '^[A-Z]{5}[0-9]{4}[A-Z]$')
     OR (v_email IS NOT NULL AND (length(v_email) > 200 OR v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'))
     OR (v_phone IS NOT NULL AND (length(v_phone) > 40 OR length(regexp_replace(v_phone, '\D', '', 'g')) < 7)) THEN
    RAISE EXCEPTION 'invalid billing details' USING ERRCODE = '22023';
  END IF;
  -- A GSTIN carries the PAN (characters 3 to 12).
  v_pan := coalesce(v_pan, substr(v_gstin, 3, 10));

  INSERT INTO public.companies (agency_id, sub_account_id, name, gstin, pan, address, state_code, email, phone, owner_user_id)
  VALUES (c.agency_id, c.sub_account_id, v_name, v_gstin, v_pan, v_address, v_state, v_email, v_phone, c.owner_user_id)
  ON CONFLICT (sub_account_id, lower(btrim(name))) DO UPDATE SET
    gstin = coalesce(excluded.gstin, public.companies.gstin),
    pan = coalesce(excluded.pan, public.companies.pan),
    address = excluded.address,
    state_code = excluded.state_code,
    email = coalesce(excluded.email, public.companies.email),
    phone = coalesce(excluded.phone, public.companies.phone)
  RETURNING id INTO v_company;

  UPDATE public.contacts ct SET company_id = v_company,
    email = CASE WHEN ct.email IS NULL AND v_email IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.contacts o WHERE o.sub_account_id = ct.sub_account_id AND lower(o.email) = v_email AND o.id <> ct.id)
      THEN v_email ELSE ct.email END,
    phone = coalesce(ct.phone, v_phone)
  WHERE ct.id = c.id;

  INSERT INTO public.contact_notes (agency_id, sub_account_id, contact_id, body)
  VALUES (c.agency_id, c.sub_account_id, c.id, 'Billing details received from the billing details form: ' || v_name
    || coalesce(' · GSTIN ' || v_gstin, '') || coalesce(' · PAN ' || v_pan, ''));
  RETURN v_company;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.billing_details_submit(uuid, jsonb) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.billing_details_submit(uuid, jsonb) TO app_service;
