-- Warming the edge cache (docs/FUNNELS.md "Speed"): after publishing, or after the tick purged a client account's cached
-- pages, the server asks each live page once so the first real visitor gets a cached copy. This lists the addresses:
-- the account's verified domains and the published pages on them (newest first). Only app_service may call it.
CREATE FUNCTION app.public_warm_targets(p_sub_account_ids uuid[], p_limit int DEFAULT 40)
RETURNS TABLE (hostname text, slug text, home boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT d.hostname, p.slug, p.id IS NOT DISTINCT FROM d.home_page_id
  FROM public.domains d
  JOIN public.pages p ON p.sub_account_id = d.sub_account_id AND p.published_content IS NOT NULL
  WHERE d.sub_account_id = ANY (p_sub_account_ids) AND d.status = 'active' AND app.sub_account_live(d.sub_account_id)
  ORDER BY p.published_at DESC NULLS LAST, d.hostname, p.slug
  LIMIT greatest(1, least(p_limit, 200));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.public_warm_targets(uuid[], int) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.public_warm_targets(uuid[], int) TO app_service;
