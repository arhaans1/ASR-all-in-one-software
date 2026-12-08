-- A client account's own sending domain is used as soon as it's first verified: when the account isn't
-- already sending from one of its domains, the verified domain becomes its from domain (keeping a chosen
-- from address, else hello@). Later checks don't switch it again, so an account that picks the shared
-- address afterwards keeps it. Removing the domain (or SES failing it) falls back to the shared address.
CREATE OR REPLACE FUNCTION app.set_sending_domain_status(p_id uuid, p_status text, p_mail_from_status text, p_error text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_sub uuid;
  v_was_verified timestamptz;
BEGIN
  SELECT d.sub_account_id, d.verified_at INTO v_sub, v_was_verified FROM public.sending_domains d WHERE d.id = p_id FOR UPDATE;
  IF v_sub IS NULL THEN RETURN; END IF;
  UPDATE public.sending_domains SET
    status = CASE WHEN p_status IN ('pending', 'verified', 'failed') THEN p_status ELSE status END,
    mail_from_status = left(p_mail_from_status, 40),
    last_error = left(p_error, 500),
    last_checked_at = now(),
    verified_at = CASE WHEN p_status = 'verified' THEN coalesce(verified_at, now()) ELSE NULL END
  WHERE id = p_id;
  IF p_status <> 'verified' OR v_was_verified IS NOT NULL THEN RETURN; END IF;
  PERFORM app.ensure_email_settings(v_sub);
  UPDATE public.email_settings e SET domain_id = p_id, from_local = coalesce(nullif(e.from_local, ''), 'hello')
  WHERE e.sub_account_id = v_sub
    AND NOT EXISTS (SELECT 1 FROM public.sending_domains o WHERE o.id = e.domain_id AND o.status = 'verified');
END; $$;
