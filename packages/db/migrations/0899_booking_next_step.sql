-- A booking calendar on a funnel page sends people to the funnel's next step once booked, instead of "You're booked!"
-- (docs/CALENDARS.md "Booking calendar in a funnel"). app.published_page_values (anon, signed-out page reads) also
-- returns the steps after the page's own step, in order: their key and kind, the address of page steps that are
-- published (nothing for unpublished ones), and the link of checkout and link steps. All of it is already public on
-- the live funnel (the pages' addresses, where its forms and buttons send people). Grants are kept (CREATE OR REPLACE).
CREATE OR REPLACE FUNCTION app.published_page_values(p_page_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'custom_values', coalesce((SELECT jsonb_object_agg(cv.key, cv.value) FROM public.custom_values cv
                               WHERE cv.sub_account_id = p.sub_account_id
                                 AND p.published_content::text ~ ('custom_values\.' || cv.key || '([^a-z0-9_]|$)')), '{}'::jsonb),
    'funnel', (SELECT jsonb_build_object(
                 'name', f.name, 'type', f.type, 'settings', f.settings, 'webinar_id', f.assets ->> 'webinarId',
                 'next', coalesce((
                   SELECT jsonb_agg(jsonb_build_object(
                            'key', n.key, 'kind', n.kind, 'slug', np.slug,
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
