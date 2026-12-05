-- Matching a form, booking, checkout or webinar sign-up to a contact (docs/FORMS.md "Matching submissions to
-- contacts"): with no email match, the phone number matched even a contact with another email, so two people who
-- share a phone (family members, often in India) became one contact. The second one's name overwrote the first's,
-- and what they bought (a course, a community) went to the first one's email. A phone match now skips contacts
-- with a different email; contacts without an email (imported, WhatsApp) still match by phone.

CREATE OR REPLACE FUNCTION app.match_contact(p_sub_account_id uuid, p_email text, p_phone text) RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v uuid; v_email text := nullif(lower(trim(p_email)), ''); v_phone text := nullif(trim(p_phone), ''); v_key text := app.phone_key(p_phone);
BEGIN
  IF v_email IS NOT NULL THEN
    SELECT c.id INTO v FROM public.contacts c WHERE c.sub_account_id = p_sub_account_id AND lower(c.email) = v_email ORDER BY c.created_at LIMIT 1;
    IF v IS NOT NULL THEN RETURN v; END IF;
  END IF;
  IF v_key IS NOT NULL THEN
    SELECT c.id INTO v FROM public.contacts c
    WHERE c.sub_account_id = p_sub_account_id AND c.phone IS NOT NULL AND app.phone_key(c.phone) = v_key
      AND (v_email IS NULL OR nullif(trim(c.email), '') IS NULL)
    ORDER BY (c.phone = v_phone) DESC, c.created_at LIMIT 1;
  END IF;
  RETURN v;
END; $$;
