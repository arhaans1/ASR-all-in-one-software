-- Custom domains: a state between "DNS verified" and "connected" while the SSL certificate is being issued
-- (docs/FUNNELS.md "Connecting a domain"). Additive: the check allows one more value and no row changes, so the code
-- that is live today keeps working. Apply it before the code that saves the new state is deployed.
ALTER TABLE "domains" DROP CONSTRAINT "domains_status_check";--> statement-breakpoint
ALTER TABLE "domains" ADD CONSTRAINT "domains_status_check" CHECK ("domains"."status" in ('pending', 'issuing_ssl', 'active', 'error'));
--> statement-breakpoint
-- As in 0153, and domains whose certificate is being issued every 5 minutes until HTTPS works, however old they are.
CREATE OR REPLACE FUNCTION app.custom_domains_to_check(p_limit int) RETURNS TABLE (id uuid, hostname text, status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT d.id, d.hostname, d.status FROM public.domains d
  WHERE (d.status = 'pending' AND d.created_at > now() - interval '7 days' AND (d.checked_at IS NULL OR d.checked_at < now() - interval '5 minutes'))
     OR (d.status = 'issuing_ssl' AND (d.checked_at IS NULL OR d.checked_at < now() - interval '5 minutes'))
     OR (d.status NOT IN ('pending', 'issuing_ssl') AND (d.checked_at IS NULL OR d.checked_at < now() - interval '1 day'))
  ORDER BY d.checked_at NULLS FIRST LIMIT least(greatest(p_limit, 1), 50);
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.set_custom_domain_check(p_id uuid, p_status text, p_detail text, p_records jsonb) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.domains SET
    status = CASE WHEN p_status IN ('pending', 'issuing_ssl', 'active', 'error') THEN p_status ELSE status END,
    status_detail = left(p_detail, 500),
    verification = CASE WHEN jsonb_typeof(p_records) = 'array' THEN p_records ELSE '[]'::jsonb END,
    checked_at = now()
  WHERE id = p_id;
$$;
--> statement-breakpoint
-- Whether a hostname is any account's domain or an agency's app domain, before a root domain's www. redirect is added or
-- removed at the host. Yes or no only: adding a domain already tells a person this much (domains.hostname is unique).
CREATE FUNCTION app.hostname_in_use(p_hostname text) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.domains d WHERE d.hostname = lower(p_hostname))
      OR EXISTS (SELECT 1 FROM public.agencies a WHERE a.branding ? 'appDomain' AND lower(a.branding ->> 'appDomain') = lower(p_hostname));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.hostname_in_use(text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.hostname_in_use(text) TO authenticated, app_service;
