-- Lead validation (docs/FORMS.md): an agency's optional paid mailbox checker. Agency owners and
-- admins (team.manage) save the key and switch it on; the key itself is never readable through
-- the API roles. The form submit endpoint reads it with the service role, only when switched on.

CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.agency_mailbox_checkers FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE ON public.agency_mailbox_checkers FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.agency_mailbox_checkers ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.agency_mailbox_checkers FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT (id, agency_id, provider, key_hint, enabled, created_by, created_at, updated_at) ON public.agency_mailbox_checkers TO authenticated;
--> statement-breakpoint
CREATE POLICY agency_mailbox_checkers_select ON public.agency_mailbox_checkers FOR SELECT TO authenticated USING (app.can_agency(agency_id, 'team.manage'));
--> statement-breakpoint

-- Save (or replace) the provider and key; p_encrypted null keeps the saved key (e.g. switching on or off).
CREATE FUNCTION app.save_mailbox_checker(p_agency_id uuid, p_provider text, p_encrypted text, p_hint text, p_enabled boolean) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.can_agency(p_agency_id, 'team.manage') THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF p_provider NOT IN ('zerobounce', 'neverbounce') THEN RAISE EXCEPTION 'pick ZeroBounce or NeverBounce' USING ERRCODE = '22023'; END IF;
  IF p_encrypted IS NULL THEN
    UPDATE public.agency_mailbox_checkers SET provider = p_provider, enabled = coalesce(p_enabled, false) WHERE agency_id = p_agency_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'add the API key first' USING ERRCODE = '22023'; END IF;
    RETURN;
  END IF;
  IF p_encrypted !~ '^v1\.' THEN RAISE EXCEPTION 'invalid' USING ERRCODE = '22023'; END IF;
  INSERT INTO public.agency_mailbox_checkers (agency_id, provider, encrypted_key, key_hint, enabled, created_by)
  VALUES (p_agency_id, p_provider, p_encrypted, left(coalesce(p_hint, ''), 8), coalesce(p_enabled, false), auth.uid())
  ON CONFLICT (agency_id) DO UPDATE SET provider = excluded.provider, encrypted_key = excluded.encrypted_key, key_hint = excluded.key_hint,
    enabled = excluded.enabled, created_by = excluded.created_by;
END; $$;
--> statement-breakpoint

-- For the form submit endpoint (withService): the checker of the agency that owns this form, if switched on.
CREATE FUNCTION app.form_mailbox_checker(p_form_id uuid) RETURNS TABLE (provider text, encrypted_key text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.provider, c.encrypted_key FROM public.forms f JOIN public.agency_mailbox_checkers c ON c.agency_id = f.agency_id
  WHERE f.id = p_form_id AND c.enabled;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.save_mailbox_checker(uuid, text, text, text, boolean), app.form_mailbox_checker(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.save_mailbox_checker(uuid, text, text, text, boolean) TO authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.form_mailbox_checker(uuid) TO app_service;
