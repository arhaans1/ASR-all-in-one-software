-- Agency-level sending domains for the built-in email service. The agency verifies a domain once
-- (Amazon SES identity, Easy DKIM) and picks it as the default: every client account without its own
-- verified domain then sends from its shared alias on it (<account-alias>@mail.youragency.com)
-- instead of the platform's shared domain.

CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.agency_sending_domains FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.agency_sending_domains FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.agency_sending_domains ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- The agency's team sees them; whoever manages white-label (owners) adds and removes them.
CREATE POLICY agency_sending_domains_select ON public.agency_sending_domains FOR SELECT TO authenticated
  USING (app.is_agency_member(agency_id));
--> statement-breakpoint
CREATE POLICY agency_sending_domains_insert ON public.agency_sending_domains FOR INSERT TO authenticated
  WITH CHECK (app.can_agency(agency_id, 'white_label.manage') AND status = 'pending' AND verified_at IS NULL AND NOT is_default);
--> statement-breakpoint
CREATE POLICY agency_sending_domains_delete ON public.agency_sending_domains FOR DELETE TO authenticated
  USING (app.can_agency(agency_id, 'white_label.manage'));
--> statement-breakpoint
REVOKE UPDATE, TRUNCATE ON public.agency_sending_domains FROM anon, authenticated;
--> statement-breakpoint

-- An SES identity lives in one place only: a domain is either an agency's or one client account's.
CREATE FUNCTION app.sending_domain_unclaimed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF (TG_TABLE_NAME = 'sending_domains' AND EXISTS (SELECT 1 FROM public.agency_sending_domains WHERE domain = NEW.domain))
     OR (TG_TABLE_NAME = 'agency_sending_domains' AND EXISTS (SELECT 1 FROM public.sending_domains WHERE domain = NEW.domain)) THEN
    RAISE EXCEPTION 'domain already added' USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.sending_domain_unclaimed() FROM public;
--> statement-breakpoint
CREATE TRIGGER domain_unclaimed BEFORE INSERT ON public.sending_domains FOR EACH ROW EXECUTE FUNCTION app.sending_domain_unclaimed();
--> statement-breakpoint
CREATE TRIGGER domain_unclaimed BEFORE INSERT ON public.agency_sending_domains FOR EACH ROW EXECUTE FUNCTION app.sending_domain_unclaimed();
--> statement-breakpoint

-- After SES created the identity: its DKIM tokens and MAIL FROM subdomain.
CREATE FUNCTION app.set_agency_sending_domain_tokens(p_id uuid, p_tokens text[], p_mail_from text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_agency uuid;
BEGIN
  SELECT agency_id INTO v_agency FROM public.agency_sending_domains WHERE id = p_id;
  IF v_agency IS NULL OR NOT app.can_agency(v_agency, 'white_label.manage') THEN RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501'; END IF;
  UPDATE public.agency_sending_domains SET dkim_tokens = p_tokens[1:3], mail_from_domain = left(p_mail_from, 253) WHERE id = p_id;
END; $$;
--> statement-breakpoint

-- Picks the domain client accounts share (a verified one of this agency), or none (null).
CREATE FUNCTION app.set_agency_default_sending_domain(p_agency_id uuid, p_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.can_agency(p_agency_id, 'white_label.manage') THEN RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501'; END IF;
  IF p_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.agency_sending_domains WHERE id = p_id AND agency_id = p_agency_id AND status = 'verified') THEN
    RAISE EXCEPTION 'not a verified domain of this agency' USING ERRCODE = '22023';
  END IF;
  UPDATE public.agency_sending_domains SET is_default = false WHERE agency_id = p_agency_id AND is_default AND id IS DISTINCT FROM p_id;
  IF p_id IS NOT NULL THEN UPDATE public.agency_sending_domains SET is_default = true WHERE id = p_id AND NOT is_default; END IF;
END; $$;
--> statement-breakpoint

-- The domain a client account's shared alias uses: its agency's default, once verified (null = the platform's).
CREATE FUNCTION app.agency_shared_email_domain(p_agency_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT domain FROM public.agency_sending_domains WHERE agency_id = p_agency_id AND is_default AND status = 'verified';
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.agency_shared_email_domain(uuid) FROM public;
--> statement-breakpoint

-- For a client account's email settings page (as the user).
CREATE FUNCTION app.email_shared_domain(p_sub_account_id uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.has_module(p_sub_account_id, 'conversations') THEN RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501'; END IF;
  RETURN app.agency_shared_email_domain((SELECT agency_id FROM public.sub_accounts WHERE id = p_sub_account_id));
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.set_agency_sending_domain_tokens(uuid, text[], text), app.set_agency_default_sending_domain(uuid, uuid), app.email_shared_domain(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.set_agency_sending_domain_tokens(uuid, text[], text), app.set_agency_default_sending_domain(uuid, uuid), app.email_shared_domain(uuid) TO authenticated;
--> statement-breakpoint

-- ── Server-only (app_service) ────────────────────────────────────────────────────────

-- The sender now also says which domain the shared alias uses (the agency's, or null for the platform's).
DROP FUNCTION app.email_sender(uuid, text);
--> statement-breakpoint
CREATE FUNCTION app.email_sender(p_sub_account_id uuid, p_to text)
RETURNS TABLE (provider text, from_local text, domain text, from_name text, reply_to text, physical_address text,
  fallback_local text, paused boolean, pause_reason text, suppressed boolean, business_name text, agency_id uuid, shared_domain text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE r public.email_settings;
BEGIN
  r := app.ensure_email_settings(p_sub_account_id);
  IF r IS NULL THEN RETURN; END IF;
  RETURN QUERY
  SELECT r.provider, r.from_local,
    (SELECT d.domain FROM public.sending_domains d WHERE d.id = r.domain_id AND d.status = 'verified'),
    coalesce(nullif(r.from_name, ''), s.name), nullif(r.reply_to, ''), nullif(r.physical_address, ''),
    r.fallback_local, r.paused_at IS NOT NULL, r.pause_reason,
    EXISTS (SELECT 1 FROM public.contacts c WHERE c.sub_account_id = p_sub_account_id AND lower(c.email) = lower(p_to) AND c.email_status <> 'ok'),
    s.name, s.agency_id, app.agency_shared_email_domain(s.agency_id)
  FROM public.sub_accounts s WHERE s.id = p_sub_account_id;
END; $$;
--> statement-breakpoint

-- Agency domains waiting for DNS (every 10 minutes for 3 days), and verified ones daily.
CREATE FUNCTION app.agency_sending_domains_to_check(p_limit int) RETURNS TABLE (id uuid, domain text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT d.id, d.domain FROM public.agency_sending_domains d
  WHERE (d.status = 'pending' AND d.created_at > now() - interval '3 days' AND (d.last_checked_at IS NULL OR d.last_checked_at < now() - interval '10 minutes'))
     OR (d.status <> 'pending' AND (d.last_checked_at IS NULL OR d.last_checked_at < now() - interval '1 day'))
  ORDER BY d.last_checked_at NULLS FIRST LIMIT least(greatest(p_limit, 1), 50);
$$;
--> statement-breakpoint
CREATE FUNCTION app.set_agency_sending_domain_status(p_id uuid, p_status text, p_mail_from_status text, p_error text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.agency_sending_domains SET
    status = CASE WHEN p_status IN ('pending', 'verified', 'failed') THEN p_status ELSE status END,
    mail_from_status = left(p_mail_from_status, 40),
    last_error = left(p_error, 500),
    last_checked_at = now(),
    verified_at = CASE WHEN p_status = 'verified' THEN coalesce(verified_at, now()) ELSE NULL END
  WHERE id = p_id;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.email_sender(uuid, text), app.agency_sending_domains_to_check(int), app.set_agency_sending_domain_status(uuid, text, text, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.email_sender(uuid, text), app.agency_sending_domains_to_check(int), app.set_agency_sending_domain_status(uuid, text, text, text) TO app_service;
