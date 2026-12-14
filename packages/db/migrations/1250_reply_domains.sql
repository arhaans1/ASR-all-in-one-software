ALTER TABLE "agency_sending_domains" ADD COLUMN "reply_status" text;--> statement-breakpoint
ALTER TABLE "agency_sending_domains" ADD COLUMN "reply_dkim_tokens" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "agency_sending_domains" ADD COLUMN "reply_error" text;--> statement-breakpoint
ALTER TABLE "agency_sending_domains" ADD COLUMN "reply_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "sending_domains" ADD COLUMN "reply_status" text;--> statement-breakpoint
ALTER TABLE "sending_domains" ADD COLUMN "reply_dkim_tokens" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "sending_domains" ADD COLUMN "reply_error" text;--> statement-breakpoint
ALTER TABLE "sending_domains" ADD COLUMN "reply_checked_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "agency_sending_domains" ADD CONSTRAINT "agency_sending_domains_reply_status_check" CHECK ("agency_sending_domains"."reply_status" in ('pending', 'verified', 'failed'));--> statement-breakpoint
ALTER TABLE "sending_domains" ADD CONSTRAINT "sending_domains_reply_status_check" CHECK ("sending_domains"."reply_status" in ('pending', 'verified', 'failed'));--> statement-breakpoint

-- ── Replies at reply.<domain> on a client's or agency's own sending domain (docs/AMAZON_SES.md) ──────────

-- Turns replies at reply.<domain> on (after SES created that identity in the receiving region: its DKIM tokens)
-- or off, for a client account's domain (its admins).
CREATE FUNCTION app.set_reply_domain(p_id uuid, p_on boolean, p_tokens text[]) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_sub uuid;
BEGIN
  SELECT sub_account_id INTO v_sub FROM public.sending_domains WHERE id = p_id;
  IF v_sub IS NULL OR NOT app.can_manage_sub_account(v_sub) THEN RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501'; END IF;
  UPDATE public.sending_domains SET
    reply_status = CASE WHEN p_on THEN 'pending' END,
    reply_dkim_tokens = CASE WHEN p_on THEN coalesce(p_tokens[1:3], '{}') ELSE '{}' END,
    reply_error = NULL,
    reply_checked_at = NULL
  WHERE id = p_id;
END; $$;
--> statement-breakpoint

-- The same for an agency's domain (white_label.manage).
CREATE FUNCTION app.set_agency_reply_domain(p_id uuid, p_on boolean, p_tokens text[]) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_agency uuid;
BEGIN
  SELECT agency_id INTO v_agency FROM public.agency_sending_domains WHERE id = p_id;
  IF v_agency IS NULL OR NOT app.can_agency(v_agency, 'white_label.manage') THEN RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501'; END IF;
  UPDATE public.agency_sending_domains SET
    reply_status = CASE WHEN p_on THEN 'pending' END,
    reply_dkim_tokens = CASE WHEN p_on THEN coalesce(p_tokens[1:3], '{}') ELSE '{}' END,
    reply_error = NULL,
    reply_checked_at = NULL
  WHERE id = p_id;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.set_reply_domain(uuid, boolean, text[]), app.set_agency_reply_domain(uuid, boolean, text[]) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.set_reply_domain(uuid, boolean, text[]), app.set_agency_reply_domain(uuid, boolean, text[]) TO authenticated;
--> statement-breakpoint

-- ── Server-only (app_service) ────────────────────────────────────────────────────────

-- Reply subdomains waiting for DNS (every 10 minutes while pending), and the others once a day.
CREATE FUNCTION app.reply_domains_to_check(p_limit int) RETURNS TABLE (owner text, id uuid, domain text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT x.owner, x.id, x.domain FROM (
    SELECT 'account'::text, d.id, d.domain, d.reply_checked_at FROM public.sending_domains d
    WHERE d.reply_status IS NOT NULL AND (d.reply_checked_at IS NULL
      OR d.reply_checked_at < now() - CASE WHEN d.reply_status = 'pending' THEN interval '10 minutes' ELSE interval '1 day' END)
    UNION ALL
    SELECT 'agency'::text, d.id, d.domain, d.reply_checked_at FROM public.agency_sending_domains d
    WHERE d.reply_status IS NOT NULL AND (d.reply_checked_at IS NULL
      OR d.reply_checked_at < now() - CASE WHEN d.reply_status = 'pending' THEN interval '10 minutes' ELSE interval '1 day' END)
  ) x (owner, id, domain, checked)
  ORDER BY x.checked NULLS FIRST LIMIT least(greatest(p_limit, 1), 50);
$$;
--> statement-breakpoint
CREATE FUNCTION app.set_reply_domain_status(p_owner text, p_id uuid, p_status text, p_error text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_status NOT IN ('pending', 'verified', 'failed') THEN RAISE EXCEPTION 'bad status' USING ERRCODE = '22023'; END IF;
  IF p_owner = 'agency' THEN
    UPDATE public.agency_sending_domains SET reply_status = p_status, reply_error = left(p_error, 500), reply_checked_at = now()
    WHERE id = p_id AND reply_status IS NOT NULL;
  ELSE
    UPDATE public.sending_domains SET reply_status = p_status, reply_error = left(p_error, 500), reply_checked_at = now()
    WHERE id = p_id AND reply_status IS NOT NULL;
  END IF;
END; $$;
--> statement-breakpoint

-- The reply domain for emails sent from p_domain (the account's own domain or its agency's shared one):
-- reply.<domain> once that is verified, else null (replies then use the platform's receiving domain).
CREATE FUNCTION app.email_reply_domain(p_domain text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT 'reply.' || lower(p_domain) WHERE EXISTS (
    SELECT 1 FROM public.sending_domains d WHERE d.domain = lower(p_domain) AND d.reply_status = 'verified'
    UNION ALL
    SELECT 1 FROM public.agency_sending_domains d WHERE d.domain = lower(p_domain) AND d.reply_status = 'verified');
$$;
--> statement-breakpoint

-- Whether a reply received at p_domain (reply.<domain>) may go to this account or contact: the domain is a
-- reply subdomain of that account's own domain or of its agency's (set up, even if SES verified it before
-- our check did). The signed address already names the account or contact; this keeps each reply domain to
-- its own account and agency.
CREATE FUNCTION app.reply_domain_allowed(p_domain text, p_sub_account_id uuid, p_contact_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH acct AS (
    SELECT s.id, s.agency_id FROM public.sub_accounts s
    WHERE s.id = coalesce(p_sub_account_id, (SELECT c.sub_account_id FROM public.contacts c WHERE c.id = p_contact_id))
  )
  SELECT EXISTS (
    SELECT 1 FROM acct JOIN public.sending_domains d ON d.sub_account_id = acct.id
    WHERE 'reply.' || d.domain = lower(p_domain) AND d.reply_status IS NOT NULL
    UNION ALL
    SELECT 1 FROM acct JOIN public.agency_sending_domains d ON d.agency_id = acct.agency_id
    WHERE 'reply.' || d.domain = lower(p_domain) AND d.reply_status IS NOT NULL);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.reply_domains_to_check(int), app.set_reply_domain_status(text, uuid, text, text),
  app.email_reply_domain(text), app.reply_domain_allowed(text, uuid, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.reply_domains_to_check(int), app.set_reply_domain_status(text, uuid, text, text),
  app.email_reply_domain(text), app.reply_domain_allowed(text, uuid, uuid) TO app_service;
