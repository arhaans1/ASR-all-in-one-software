-- Custom domains: SSL certificates are asked for as soon as DNS is verified and retried with growing waits, and the
-- agency is emailed once when it can't be fixed without someone (docs/FUNNELS.md "Connecting a domain").
-- Additive: new columns with defaults. The code that is live today keeps working (it calls the four-argument
-- app.set_custom_domain_check, kept below). Apply it before the code that reads the new columns is deployed.
ALTER TABLE "domains" ADD COLUMN "ssl_attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "domains" ADD COLUMN "ssl_last_attempt_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "domains" ADD COLUMN "ssl_next_retry_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "domains" ADD COLUMN "ssl_last_error" text;--> statement-breakpoint
ALTER TABLE "domains" ADD COLUMN "ssl_alerted_at" timestamp with time zone;
--> statement-breakpoint
-- Which domains the jobs tick checks now, with what the next certificate attempt needs to know:
--  * waiting for DNS: every 5 minutes for a week, then every 6 hours for 90 days (DNS is often pointed days later);
--  * certificate being issued: when its next attempt is due;
--  * connected: daily, or hourly while its www. address still needs a certificate (status_detail says so);
--  * problem: daily, or earlier when a next attempt is set.
-- Certificates first, so a long list of daily checks never holds one up.
DROP FUNCTION app.custom_domains_to_check(int);
--> statement-breakpoint
CREATE FUNCTION app.custom_domains_to_check(p_limit int)
RETURNS TABLE (id uuid, hostname text, status text, status_detail text, ssl_attempts int, ssl_last_attempt_at timestamptz,
               ssl_next_retry_at timestamptz, ssl_last_error text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT d.id, d.hostname, d.status, d.status_detail, d.ssl_attempts, d.ssl_last_attempt_at, d.ssl_next_retry_at, d.ssl_last_error
  FROM public.domains d
  WHERE (d.status = 'pending' AND d.created_at > now() - interval '7 days' AND (d.checked_at IS NULL OR d.checked_at < now() - interval '5 minutes'))
     OR (d.status = 'pending' AND d.created_at > now() - interval '90 days' AND (d.checked_at IS NULL OR d.checked_at < now() - interval '6 hours'))
     OR (d.status = 'issuing_ssl' AND (d.ssl_next_retry_at IS NULL OR d.ssl_next_retry_at <= now()))
     OR (d.status = 'active' AND (d.checked_at IS NULL OR d.checked_at < now() - CASE WHEN d.status_detail IS NULL THEN interval '1 day' ELSE interval '1 hour' END))
     OR (d.status = 'error' AND (d.checked_at IS NULL OR d.checked_at < now() - interval '1 day' OR d.ssl_next_retry_at <= now()))
  ORDER BY (d.status = 'issuing_ssl') DESC, d.checked_at NULLS FIRST LIMIT least(greatest(p_limit, 1), 50);
$$;
--> statement-breakpoint
-- For the code live before this migration: it doesn't know the new columns, so a certificate being issued is looked at
-- again in 5 minutes, as before.
CREATE OR REPLACE FUNCTION app.set_custom_domain_check(p_id uuid, p_status text, p_detail text, p_records jsonb) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.domains SET
    status = CASE WHEN p_status IN ('pending', 'issuing_ssl', 'active', 'error') THEN p_status ELSE status END,
    status_detail = left(p_detail, 500),
    verification = CASE WHEN jsonb_typeof(p_records) = 'array' THEN p_records ELSE '[]'::jsonb END,
    checked_at = now(),
    ssl_attempts = CASE WHEN p_status IN ('pending', 'active') THEN 0 ELSE ssl_attempts END,
    ssl_last_error = CASE WHEN p_status IN ('pending', 'active') THEN NULL ELSE ssl_last_error END,
    ssl_next_retry_at = CASE WHEN p_status = 'issuing_ssl' THEN now() + interval '5 minutes' END,
    ssl_alerted_at = CASE WHEN p_status IN ('pending', 'active') THEN NULL ELSE ssl_alerted_at END
  WHERE id = p_id;
$$;
--> statement-breakpoint
-- A check's result with its certificate attempts: p_ssl is {attempts, lastAttemptAt, nextRetryAt, lastError}. Connected,
-- waiting for DNS, or DNS only just verified: the count starts again and a new problem may be emailed about again.
CREATE FUNCTION app.set_custom_domain_check(p_id uuid, p_status text, p_detail text, p_records jsonb, p_ssl jsonb) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.domains SET
    status = CASE WHEN p_status IN ('pending', 'issuing_ssl', 'active', 'error') THEN p_status ELSE status END,
    status_detail = left(p_detail, 500),
    verification = CASE WHEN jsonb_typeof(p_records) = 'array' THEN p_records ELSE '[]'::jsonb END,
    checked_at = now(),
    ssl_attempts = coalesce((p_ssl ->> 'attempts')::int, 0),
    ssl_last_attempt_at = (p_ssl ->> 'lastAttemptAt')::timestamptz,
    ssl_next_retry_at = (p_ssl ->> 'nextRetryAt')::timestamptz,
    ssl_last_error = left(p_ssl ->> 'lastError', 500),
    ssl_alerted_at = CASE WHEN p_status IN ('pending', 'active') OR status = 'pending' THEN NULL ELSE ssl_alerted_at END
  WHERE id = p_id;
$$;
--> statement-breakpoint
-- The tick's email to the agency: takes the domains whose certificate failed for good and that nobody was told about
-- (marking them told), with who gets it, as app.intake_alert_emails_claim does: the agency's own address (its support
-- email, else its owners) and its alert emails, lower case, no repeats. Problems from before this migration have no
-- ssl_last_error, so they send nothing.
CREATE FUNCTION app.domain_ssl_alerts_claim(p_limit int)
RETURNS TABLE (domain_id uuid, hostname text, purpose text, status_detail text, sub_account_id uuid, account_name text,
               agency_id uuid, agency_name text, branding jsonb, emails text[])
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
BEGIN
  RETURN QUERY
  WITH due AS (
    SELECT d.id FROM public.domains d
    WHERE d.status = 'error' AND d.ssl_last_error IS NOT NULL AND d.ssl_alerted_at IS NULL
    ORDER BY d.checked_at NULLS FIRST
    LIMIT greatest(1, least(coalesce(p_limit, 20), 100))
    FOR UPDATE OF d SKIP LOCKED
  ), claimed AS (
    UPDATE public.domains d SET ssl_alerted_at = now() FROM due WHERE d.id = due.id
    RETURNING d.id, d.hostname, d.purpose, d.status_detail, d.agency_id, d.sub_account_id
  )
  SELECT c.id, c.hostname, c.purpose, c.status_detail, s.id, s.name, a.id, a.name, a.branding,
    coalesce((
      SELECT array_agg(DISTINCT lower(btrim(r.email))) FROM (
        SELECT ss.support_email AS email FROM public.agency_support_settings ss
        WHERE ss.agency_id = a.id AND ss.support_email IS NOT NULL
        UNION ALL
        SELECT p.email FROM public.memberships m JOIN public.roles ro ON ro.id = m.role_id JOIN public.profiles p ON p.id = m.user_id
        WHERE m.agency_id = a.id AND m.sub_account_id IS NULL AND m.status = 'active' AND ro.key = 'agency_owner' AND p.email IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM public.agency_support_settings ss WHERE ss.agency_id = a.id AND ss.support_email IS NOT NULL)
        UNION ALL
        SELECT e FROM public.agency_alert_settings al, unnest(al.emails) e WHERE al.agency_id = a.id
      ) r WHERE btrim(coalesce(r.email, '')) <> ''), '{}'::text[])
  FROM claimed c
  JOIN public.sub_accounts s ON s.id = c.sub_account_id
  JOIN public.agencies a ON a.id = c.agency_id
  WHERE s.deleted_at IS NULL AND a.deleted_at IS NULL;
END $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.custom_domains_to_check(int), app.set_custom_domain_check(uuid, text, text, jsonb, jsonb), app.domain_ssl_alerts_claim(int) FROM public, anon, authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.custom_domains_to_check(int), app.set_custom_domain_check(uuid, text, text, jsonb, jsonb), app.domain_ssl_alerts_claim(int) TO app_service;
--> statement-breakpoint
-- As in 1400: the attempts' bookkeeping changes nothing a visitor sees, so it doesn't refresh the account's cached pages.
DROP TRIGGER public_cache_update ON public.domains;
--> statement-breakpoint
CREATE TRIGGER public_cache_update AFTER UPDATE ON public.domains FOR EACH ROW
WHEN ((to_jsonb(OLD) - ARRAY['status_detail', 'verification', 'checked_at', 'ssl_attempts', 'ssl_last_attempt_at', 'ssl_next_retry_at', 'ssl_last_error', 'ssl_alerted_at', 'updated_at'])
  IS DISTINCT FROM (to_jsonb(NEW) - ARRAY['status_detail', 'verification', 'checked_at', 'ssl_attempts', 'ssl_last_attempt_at', 'ssl_next_retry_at', 'ssl_last_error', 'ssl_alerted_at', 'updated_at']))
EXECUTE FUNCTION app.mark_public_cache('sub_account_id');
