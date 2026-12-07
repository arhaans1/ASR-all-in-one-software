-- Site settings per client domain (docs/FUNNELS.md "Site settings"):
--  * a 404 page (one of the same account's pages) shown at addresses with nothing on them, and a favicon;
--  * pages hidden from search engines (seo.noindex in their published content) are left out of the sitemap;
--  * app.domain_settings(host) gives visitors the domain's 404 page and favicon.

-- Like 0016's policy, and the 404 page must also be one of the same client's pages.
DROP POLICY domains_write ON public.domains;
--> statement-breakpoint
CREATE POLICY domains_write ON public.domains FOR ALL TO authenticated
  USING (app.can_manage_sub_account(sub_account_id))
  WITH CHECK (
    app.can_manage_sub_account(sub_account_id)
    AND (home_page_id IS NULL OR EXISTS (
      SELECT 1 FROM public.pages p WHERE p.id = home_page_id AND p.sub_account_id = domains.sub_account_id))
    AND (not_found_page_id IS NULL OR EXISTS (
      SELECT 1 FROM public.pages p WHERE p.id = not_found_page_id AND p.sub_account_id = domains.sub_account_id))
  );
--> statement-breakpoint
DROP TRIGGER audit ON public.domains;
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR DELETE OR UPDATE OF hostname, home_page_id, robots_txt, not_found_page_id, favicon_url ON public.domains
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint

-- 0345's, without pages hidden from search engines.
CREATE OR REPLACE FUNCTION app.domain_site_files(p_hostname text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'robots', d.robots_txt,
    'home', (SELECT p.slug FROM public.pages p WHERE p.id = d.home_page_id AND p.published_content IS NOT NULL
      AND coalesce(p.published_content #>> '{seo,noindex}', '') <> 'true'),
    'pages', coalesce((SELECT jsonb_agg(jsonb_build_object('slug', x.slug, 'updatedAt', x.published_at) ORDER BY x.slug)
      FROM (SELECT p.slug, p.published_at FROM public.pages p
        WHERE p.sub_account_id = d.sub_account_id AND p.published_content IS NOT NULL
          AND coalesce(p.published_content #>> '{seo,noindex}', '') <> 'true'
        ORDER BY p.slug LIMIT 5000) x), '[]'::jsonb))
  FROM public.domains d
  WHERE d.hostname = lower(p_hostname) AND app.sub_account_live(d.sub_account_id);
$$;
--> statement-breakpoint

-- For visitors: a client domain's 404 page (its address, only while published) and favicon. Null for an unknown domain
-- or an archived account.
CREATE FUNCTION app.domain_settings(p_hostname text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'notFound', (SELECT p.slug FROM public.pages p
      WHERE p.id = d.not_found_page_id AND p.sub_account_id = d.sub_account_id AND p.published_content IS NOT NULL),
    'favicon', d.favicon_url)
  FROM public.domains d
  WHERE d.hostname = lower(p_hostname) AND app.sub_account_live(d.sub_account_id);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.domain_settings(text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.domain_settings(text) TO anon, authenticated;
