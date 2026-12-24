-- One lookup for "which address do this client account's own audience links open on" (packages/core/src/client-origin.ts;
-- docs/FUNNELS.md "Links in messages on the client's domain"): unsubscribe links, booking links, invoices, documents,
-- review requests, webinar links, pay links... Only working domains count (status 'active': DNS verified and HTTPS works)
-- of an account that isn't deleted.
--   link_host: the domain for shared links (/u, /l, /pay, /book, /doc...), which every domain of the account serves: the
--     preferred one (p_preferred: where the visitor booked, say) while it's still one of the account's working domains,
--     else its oldest site domain (as app.portal_address_of), else its oldest portal domain.
--   site_host: the domain for its published pages; a portal domain serves the member portal instead of them.
--   agency_host: without a working domain, the preferred address when it's the agency's own working app domain.
-- All null: the caller uses the app's own address. Signed-in people only get it for an account they can open.
CREATE FUNCTION app.client_public_hosts(p_sub_account_id uuid, p_preferred text DEFAULT NULL) RETURNS TABLE (link_host text, site_host text, agency_host text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH acc AS (
    SELECT s.id, s.agency_id, lower(btrim(p_preferred)) AS preferred
    FROM public.sub_accounts s
    WHERE s.id = p_sub_account_id AND app.sub_account_live(s.id) AND (auth.uid() IS NULL OR app.can_access_sub_account(s.id))
  ), live AS (
    SELECT d.hostname, d.purpose, d.created_at, d.hostname IS NOT DISTINCT FROM acc.preferred AS wanted
    FROM acc JOIN public.domains d ON d.sub_account_id = acc.id
    WHERE d.status = 'active' AND d.hostname ~ '^[a-z0-9.-]+$'
  )
  SELECT
    (SELECT l.hostname FROM live l ORDER BY l.wanted DESC, (l.purpose = 'site') DESC, l.created_at, l.hostname LIMIT 1),
    (SELECT l.hostname FROM live l WHERE l.purpose = 'site' ORDER BY l.wanted DESC, l.created_at, l.hostname LIMIT 1),
    (SELECT acc.preferred FROM public.agencies a
      WHERE a.id = acc.agency_id AND a.branding ->> 'appDomainStatus' = 'active' AND lower(btrim(a.branding ->> 'appDomain')) = acc.preferred
        AND NOT EXISTS (SELECT 1 FROM live))
  FROM acc;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.client_public_hosts(uuid, text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.client_public_hosts(uuid, text) TO authenticated, app_service;
--> statement-breakpoint

-- As in 1438, plus the page's own live domain, for the webinar join link a funnel's page shows ({{funnel.join_link}}).
-- CREATE OR REPLACE keeps the grants.
CREATE OR REPLACE FUNCTION app.published_page_values(p_page_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'custom_values', coalesce((SELECT jsonb_object_agg(cv.key, cv.value) FROM public.custom_values cv
                               WHERE cv.sub_account_id = p.sub_account_id
                                 AND p.published_content::text ~ ('custom_values\.' || cv.key || '([^a-z0-9_]|$)')), '{}'::jsonb),
    'location', (SELECT jsonb_build_object(
                   'phone', CASE WHEN p.published_content::text ~ 'location\.phone' THEN s.business_phone END,
                   'address', CASE WHEN p.published_content::text ~ 'location\.address' THEN s.business_address END)
                 FROM public.sub_accounts s WHERE s.id = p.sub_account_id),
    'funnel', (SELECT jsonb_build_object(
                 'name', f.name, 'type', f.type, 'settings', f.settings, 'webinar_id', f.assets ->> 'webinarId',
                 'host', CASE WHEN f.assets ->> 'webinarId' IS NOT NULL THEN app.page_live_host(p.sub_account_id, p.slug) END,
                 'next', coalesce((
                   SELECT jsonb_agg(jsonb_build_object(
                            'key', n.key, 'kind', n.kind, 'slug', np.slug,
                            'host', CASE WHEN np.slug IS NOT NULL THEN app.page_live_host(p.sub_account_id, np.slug) END,
                            'url', CASE WHEN n.kind IN ('checkout', 'link') THEN n.url END)
                          ORDER BY n.position, n.created_at)
                   FROM public.funnel_steps n
                   LEFT JOIN public.pages np ON np.id = n.page_id AND np.sub_account_id = p.sub_account_id AND np.published_content IS NOT NULL
                   WHERE n.funnel_id = f.id AND (n.position, n.created_at) > (fs.position, fs.created_at)), '[]'::jsonb))
               FROM public.funnel_steps fs JOIN public.funnels f ON f.id = fs.funnel_id
               WHERE fs.page_id = p.id LIMIT 1))
  FROM public.pages p
  WHERE p.id = p_page_id AND p.published_content IS NOT NULL;
$$;
