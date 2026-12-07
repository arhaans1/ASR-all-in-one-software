-- Client domains (docs/FUNNELS.md "Sitemap, robots.txt and redirects", GoHighLevel's site settings):
--  * URL redirects per domain (site_redirects): everyone with Pages & websites sees them; admins (who manage the
--    domains) add and remove them. Visitors are sent on by app.domain_redirect, only where no page is live.
--  * /robots.txt (the domain's own text, or allow all) and /sitemap.xml (the account's published pages) from
--    app.domain_site_files.

CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.site_redirects FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.site_redirects FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.site_redirects ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.site_redirects FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT, INSERT, UPDATE, DELETE ON public.site_redirects TO authenticated;
--> statement-breakpoint
CREATE POLICY site_redirects_select ON public.site_redirects FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'funnels'));
--> statement-breakpoint
-- Like domains_write: admins; the domain must be the same client account's.
CREATE POLICY site_redirects_write ON public.site_redirects FOR ALL TO authenticated
  USING (app.can_manage_sub_account(sub_account_id) AND app.has_module(sub_account_id, 'funnels'))
  WITH CHECK (
    app.can_manage_sub_account(sub_account_id) AND app.has_module(sub_account_id, 'funnels')
    AND EXISTS (SELECT 1 FROM public.domains d WHERE d.id = domain_id AND d.sub_account_id = site_redirects.sub_account_id)
  );
--> statement-breakpoint

-- A domain's robots.txt is part of its audited settings.
DROP TRIGGER audit ON public.domains;
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR DELETE OR UPDATE OF hostname, home_page_id, robots_txt ON public.domains
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint

-- For visitors: where an address on a client's domain redirects to (case and a trailing slash ignored), or no row.
CREATE FUNCTION app.domain_redirect(p_hostname text, p_path text) RETURNS TABLE(target text, permanent boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT r.target, r.permanent
  FROM public.domains d
  JOIN public.site_redirects r ON r.domain_id = d.id
  WHERE d.hostname = lower(p_hostname) AND app.sub_account_live(d.sub_account_id)
    AND r.path = lower(regexp_replace(left(coalesce(p_path, ''), 600), '/+$', ''));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.domain_redirect(text, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.domain_redirect(text, text) TO anon, authenticated;
--> statement-breakpoint

-- For visitors: a client domain's robots.txt (null = the default) and what goes in its sitemap: the home page's
-- address and the account's published pages with when they were last published (up to 5,000). Null for an unknown
-- domain or an archived account.
CREATE FUNCTION app.domain_site_files(p_hostname text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'robots', d.robots_txt,
    'home', (SELECT p.slug FROM public.pages p WHERE p.id = d.home_page_id AND p.published_content IS NOT NULL),
    'pages', coalesce((SELECT jsonb_agg(jsonb_build_object('slug', x.slug, 'updatedAt', x.published_at) ORDER BY x.slug)
      FROM (SELECT p.slug, p.published_at FROM public.pages p
        WHERE p.sub_account_id = d.sub_account_id AND p.published_content IS NOT NULL ORDER BY p.slug LIMIT 5000) x), '[]'::jsonb))
  FROM public.domains d
  WHERE d.hostname = lower(p_hostname) AND app.sub_account_live(d.sub_account_id);
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.domain_site_files(text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.domain_site_files(text) TO anon, authenticated;
