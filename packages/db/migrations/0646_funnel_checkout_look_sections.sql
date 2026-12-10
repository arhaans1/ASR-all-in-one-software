-- The checkout (/pay/<product>) of a funnel's own product takes the funnel's look (docs/FUNNELS.md "Funnel look"):
-- what get_funnel_look shows, i.e. the theme of the funnel's first section page (its draft, which set_funnel_look and
-- the Look panel write). Website (HTML) pages keep their own look and are skipped: their stored theme is only the
-- default (0645 picked an HTML landing page first). Then the live version of a section page. Cosmetic only; trusted
-- server step.
CREATE OR REPLACE FUNCTION app.product_funnel_look(p_product uuid)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN jsonb_typeof(pg.content -> 'theme') = 'object' THEN pg.content -> 'theme' ELSE pg.published_content -> 'theme' END
  FROM public.products pr
  JOIN public.funnels f ON f.sub_account_id = pr.sub_account_id
    AND (f.assets ->> 'productId' = pr.id::text OR f.settings ->> 'offerProductId' = pr.id::text)
  JOIN public.funnel_steps st ON st.funnel_id = f.id AND st.sub_account_id = f.sub_account_id AND st.page_id IS NOT NULL
  JOIN public.pages pg ON pg.id = st.page_id AND pg.sub_account_id = f.sub_account_id
  WHERE pr.id = p_product
    AND jsonb_typeof(pg.content -> 'html') IS DISTINCT FROM 'string'
    AND jsonb_typeof(pg.published_content -> 'html') IS DISTINCT FROM 'string'
    AND (jsonb_typeof(pg.content -> 'theme') = 'object' OR jsonb_typeof(pg.published_content -> 'theme') = 'object')
  ORDER BY f.created_at, st.position
  LIMIT 1;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.product_funnel_look(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.product_funnel_look(uuid) TO app_service;
