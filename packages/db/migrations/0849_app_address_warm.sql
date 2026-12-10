-- Warming app addresses (docs/FUNNELS.md "Speed"): built pages at /p/<account>/<slug> come from the edge cache too, so
-- after a purge or a deploy the server asks the live ones once, like the pages on clients' domains (0846, 0847). Lists
-- the published built pages (not website pages, which are drawn per visit there) of live client accounts without an
-- active domain of their own (accounts with one are visited on it), newest first; all accounts when the list is null.
-- Only app_service may call it.
CREATE FUNCTION app.public_warm_app_pages(p_sub_account_ids uuid[], p_limit int DEFAULT 40)
RETURNS TABLE (sub_account_id uuid, slug text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p.sub_account_id, p.slug
  FROM public.pages p
  WHERE p.published_content IS NOT NULL AND NOT (p.published_content ? 'html')
    AND (p_sub_account_ids IS NULL OR p.sub_account_id = ANY (p_sub_account_ids))
    AND app.sub_account_live(p.sub_account_id)
    AND NOT EXISTS (SELECT 1 FROM public.domains d WHERE d.sub_account_id = p.sub_account_id AND d.status = 'active')
  ORDER BY p.published_at DESC NULLS LAST, p.slug
  LIMIT greatest(1, least(p_limit, 2000));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.public_warm_app_pages(uuid[], int) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.public_warm_app_pages(uuid[], int) TO app_service;
