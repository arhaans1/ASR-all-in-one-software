-- Email billing from email_usage. The plan's monthly email allowance now counts built-in (Amazon SES)
-- sends, which the platform pays for, from email_usage.sent; mail through a client's own SMTP server is
-- theirs and doesn't count. The limit is checked when the email is sent. An agency can also cap each
-- client account's built-in email per month (email_settings.monthly_cap).

-- The sender also returns the agency's plan and this month's built-in counts (agency and account) and
-- the account's cap, so the server can check them before sending.
DROP FUNCTION app.email_sender(uuid, text);
--> statement-breakpoint

CREATE FUNCTION app.email_sender(p_sub_account_id uuid, p_to text)
RETURNS TABLE (provider text, from_local text, domain text, from_name text, reply_to text, physical_address text,
  fallback_local text, paused boolean, pause_reason text, suppressed boolean, business_name text, agency_id uuid, shared_domain text,
  plan text, agency_month_sent int, account_month_sent int, monthly_cap int)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  r public.email_settings;
  v_month date := date_trunc('month', now() AT TIME ZONE 'UTC')::date;
BEGIN
  r := app.ensure_email_settings(p_sub_account_id);
  IF r IS NULL THEN RETURN; END IF;
  RETURN QUERY
  SELECT r.provider, r.from_local,
    (SELECT d.domain FROM public.sending_domains d WHERE d.id = r.domain_id AND d.status = 'verified'),
    coalesce(nullif(r.from_name, ''), s.name), nullif(r.reply_to, ''), nullif(r.physical_address, ''),
    r.fallback_local, r.paused_at IS NOT NULL, r.pause_reason,
    EXISTS (SELECT 1 FROM public.contacts c WHERE c.sub_account_id = p_sub_account_id AND lower(c.email) = lower(p_to) AND c.email_status <> 'ok'),
    s.name, s.agency_id, app.agency_shared_email_domain(s.agency_id),
    a.plan,
    (SELECT coalesce(sum(u.sent), 0)::int FROM public.email_usage u WHERE u.agency_id = s.agency_id AND u.day >= v_month),
    (SELECT coalesce(sum(u.sent), 0)::int FROM public.email_usage u WHERE u.sub_account_id = p_sub_account_id AND u.day >= v_month),
    r.monthly_cap
  FROM public.sub_accounts s JOIN public.agencies a ON a.id = s.agency_id
  WHERE s.id = p_sub_account_id;
END; $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.email_sender(uuid, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.email_sender(uuid, text) TO app_service;
--> statement-breakpoint

-- The agency (whoever manages client plans) caps a client account's built-in email per month; null removes the cap.
CREATE FUNCTION app.set_email_monthly_cap(p_sub_account_id uuid, p_cap int) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_agency uuid;
BEGIN
  SELECT s.agency_id INTO v_agency FROM public.sub_accounts s WHERE s.id = p_sub_account_id;
  IF v_agency IS NULL OR NOT app.can_agency(v_agency, 'saas_plans.manage') THEN
    RAISE EXCEPTION 'permission denied' USING ERRCODE = '42501';
  END IF;
  IF p_cap IS NOT NULL AND p_cap <= 0 THEN RAISE EXCEPTION 'cap must be positive' USING ERRCODE = '22023'; END IF;
  PERFORM app.ensure_email_settings(p_sub_account_id);
  UPDATE public.email_settings SET monthly_cap = p_cap WHERE sub_account_id = p_sub_account_id;
END; $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.set_email_monthly_cap(uuid, int) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.set_email_monthly_cap(uuid, int) TO authenticated;
--> statement-breakpoint

-- Platform admins: built-in emails each agency sent in a month (counts only, like platform_agencies).
CREATE FUNCTION app.platform_email_usage(p_month date) RETURNS TABLE (agency_id uuid, sent int, bounced int, complained int)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT app.is_platform_admin() THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  RETURN QUERY SELECT u.agency_id, sum(u.sent)::int, sum(u.bounced)::int, sum(u.complained)::int
  FROM public.email_usage u
  WHERE u.day >= date_trunc('month', p_month)::date AND u.day < (date_trunc('month', p_month) + interval '1 month')::date
  GROUP BY u.agency_id;
END; $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.platform_email_usage(date) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.platform_email_usage(date) TO authenticated;
