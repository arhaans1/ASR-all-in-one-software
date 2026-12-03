-- Background checks for client custom domains (the jobs tick, withService): domains waiting for DNS
-- every 5 minutes for a week, connected / failed ones once a day, so a domain turns active without
-- anyone pressing "Check" and a broken one is noticed.
CREATE FUNCTION app.custom_domains_to_check(p_limit int) RETURNS TABLE (id uuid, hostname text, status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT d.id, d.hostname, d.status FROM public.domains d
  WHERE (d.status = 'pending' AND d.created_at > now() - interval '7 days' AND (d.checked_at IS NULL OR d.checked_at < now() - interval '5 minutes'))
     OR (d.status <> 'pending' AND (d.checked_at IS NULL OR d.checked_at < now() - interval '1 day'))
  ORDER BY d.checked_at NULLS FIRST LIMIT least(greatest(p_limit, 1), 50);
$$;
--> statement-breakpoint

CREATE FUNCTION app.set_custom_domain_check(p_id uuid, p_status text, p_detail text, p_records jsonb) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.domains SET
    status = CASE WHEN p_status IN ('pending', 'active', 'error') THEN p_status ELSE status END,
    status_detail = left(p_detail, 500),
    verification = CASE WHEN jsonb_typeof(p_records) = 'array' THEN p_records ELSE '[]'::jsonb END,
    checked_at = now()
  WHERE id = p_id;
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.custom_domains_to_check(int), app.set_custom_domain_check(uuid, text, text, jsonb) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.custom_domains_to_check(int), app.set_custom_domain_check(uuid, text, text, jsonb) TO app_service;
