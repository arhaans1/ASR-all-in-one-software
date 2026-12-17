-- A funnel's booking calendar goes on to the next step on the funnel's own verified domain (docs/CALENDARS.md "Booking
-- calendar in a funnel"): a page step's next page with its live domain (app.page_live_host), so the page builds
-- https://<domain>/<slug> instead of the app's /p/<account>/<slug>. Otherwise as in 0972.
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
--> statement-breakpoint

-- A paid booking's next step (where /pay/return sends them once paid): on the address they booked on, as before, or on
-- one of the account's own active site domains (a page on the app's address whose next step lives on the domain).
CREATE OR REPLACE FUNCTION app.appointment_set_after_url(p_appointment_id uuid, p_url text) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.appointments a SET after_url = p_url
  WHERE a.id = p_appointment_id AND a.after_url IS NULL AND a.origin IS NOT NULL
    AND char_length(p_url) <= 1000 AND p_url !~ '\s'
    AND (left(p_url, char_length(a.origin) + 1) = a.origin || '/'
      OR EXISTS (SELECT 1 FROM public.domains d
                 WHERE d.sub_account_id = a.sub_account_id AND d.status = 'active' AND d.purpose = 'site'
                   AND left(p_url, char_length(d.hostname) + 9) = 'https://' || d.hostname || '/'));
$$;
--> statement-breakpoint

-- The server's checks of "one of the account's own pages" (isAccountPage under withService: /pay/return's next step
-- gets the buyer's contact link and campaign) also know the account's domains. It's the visitors' own lookup.
GRANT EXECUTE ON FUNCTION app.resolve_domain(text) TO app_service;
