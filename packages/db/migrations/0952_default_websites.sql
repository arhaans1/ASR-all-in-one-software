-- A default website for every client account that has pages outside funnels (docs/FUNNELS.md "Websites"):
-- "<Business> website", holding each page that isn't a funnel step or an A/B test's variant (HTML pages included).
-- A domain whose home page is one of these pages becomes the site's domain and that page its home page. The site is a
-- draft with an empty menu, so visitors see no change; the pages keep their "updated" time.
ALTER TABLE public.pages DISABLE TRIGGER set_updated_at;
--> statement-breakpoint
WITH loose AS (
  SELECT p.id, p.sub_account_id, p.agency_id
  FROM public.pages p
  WHERE p.website_id IS NULL
    AND NOT EXISTS (SELECT 1 FROM public.funnel_steps s WHERE s.page_id = p.id)
    AND NOT EXISTS (SELECT 1 FROM public.page_ab_tests t WHERE t.variant_page_id = p.id)
    AND NOT EXISTS (SELECT 1 FROM public.websites w WHERE w.sub_account_id = p.sub_account_id)
), accounts AS (
  SELECT DISTINCT sub_account_id, agency_id FROM loose
), home AS (
  SELECT DISTINCT ON (d.sub_account_id) d.sub_account_id, d.id AS domain_id, d.home_page_id
  FROM public.domains d JOIN loose l ON l.id = d.home_page_id
  WHERE NOT EXISTS (SELECT 1 FROM public.websites w WHERE w.domain_id = d.id)
  ORDER BY d.sub_account_id, (d.status = 'active') DESC, d.created_at
), made AS (
  INSERT INTO public.websites (agency_id, sub_account_id, name, domain_id, home_page_id, footer)
  SELECT a.agency_id, a.sub_account_id,
         btrim(left(coalesce(nullif(btrim(sa.name), ''), 'Main'), 72)) || ' website',
         h.domain_id, h.home_page_id,
         jsonb_build_object('text', '© ' || extract(year FROM now())::int || ' ' || left(btrim(sa.name), 200), 'links', '[]'::jsonb, 'showMenu', true)
  FROM accounts a
  JOIN public.sub_accounts sa ON sa.id = a.sub_account_id AND sa.agency_id = a.agency_id
  LEFT JOIN home h ON h.sub_account_id = a.sub_account_id
  RETURNING id, sub_account_id
)
UPDATE public.pages p SET website_id = m.id
FROM loose l JOIN made m ON m.sub_account_id = l.sub_account_id
WHERE p.id = l.id;
--> statement-breakpoint
ALTER TABLE public.pages ENABLE TRIGGER set_updated_at;
