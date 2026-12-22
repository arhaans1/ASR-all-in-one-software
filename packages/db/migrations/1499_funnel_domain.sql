-- A funnel's own domain (docs/FUNNELS.md "A funnel's domain"): the site domain its links use; null = automatic, as before.
-- The key with sub_account_id keeps it to the same client account; removing the domain puts the funnel back on automatic.
ALTER TABLE "funnels" ADD COLUMN "domain_id" uuid;
--> statement-breakpoint
ALTER TABLE public.funnels ADD CONSTRAINT funnels_domain_fk
  FOREIGN KEY (domain_id, sub_account_id) REFERENCES public.domains (id, sub_account_id) ON DELETE SET NULL (domain_id);
--> statement-breakpoint
CREATE INDEX funnels_domain_idx ON public.funnels (domain_id) WHERE domain_id IS NOT NULL;
--> statement-breakpoint

-- As in 1436, and the domain picked for the page's funnel comes first while it's an active site domain (even one that is
-- also a website's: it was picked by hand). So the checkout link, the next step after paying or booking and
-- {{funnel.watch_link}} are on the same domain as the funnel's steps. CREATE OR REPLACE keeps the grants (app_service only).
CREATE OR REPLACE FUNCTION app.page_live_host(p_sub_account_id uuid, p_slug text) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH pg AS (
    SELECT p.id, p.website_id FROM public.pages p
    WHERE p.sub_account_id = p_sub_account_id AND p.slug = p_slug AND p.published_content IS NOT NULL
  ), funnel_pages AS (
    SELECT DISTINCT s2.page_id
    FROM pg
    JOIN public.funnel_steps s1 ON s1.page_id = pg.id AND s1.sub_account_id = p_sub_account_id
    JOIN public.funnel_steps s2 ON s2.funnel_id = s1.funnel_id AND s2.page_id IS NOT NULL
  ), chosen AS (
    SELECT f.domain_id
    FROM pg
    JOIN public.funnel_steps s ON s.page_id = pg.id AND s.sub_account_id = p_sub_account_id
    JOIN public.funnels f ON f.id = s.funnel_id AND f.sub_account_id = p_sub_account_id
    WHERE f.domain_id IS NOT NULL
  )
  SELECT d.hostname
  FROM pg
  JOIN public.domains d ON d.sub_account_id = p_sub_account_id AND d.status = 'active' AND d.purpose = 'site'
  LEFT JOIN public.websites w ON w.domain_id = d.id
  WHERE app.sub_account_live(p_sub_account_id)
    AND (w.id IS NULL OR w.id IS NOT DISTINCT FROM pg.website_id OR d.id IN (SELECT domain_id FROM chosen))
  ORDER BY
    (d.id IN (SELECT domain_id FROM chosen)) DESC,
    (w.id IS NOT NULL) DESC,
    coalesce(d.home_page_id = pg.id, false) DESC,
    coalesce(d.home_page_id IN (SELECT page_id FROM funnel_pages), false) DESC,
    d.created_at, d.hostname
  LIMIT 1;
$$;
