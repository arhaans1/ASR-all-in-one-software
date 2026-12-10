-- Funnel follow-ups (docs/FUNNELS.md "Checkout on your domain", "Paid VSL").
--
-- 1. The checkout (/pay/<product>) of a funnel's own product takes the funnel's look: the theme (brand colour, style,
--    fonts, theme tokens) of the funnel's first section page, live version first. Cosmetic only; trusted server step.
CREATE OR REPLACE FUNCTION app.product_funnel_look(p_product uuid)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(pg.published_content, pg.content) -> 'theme'
  FROM public.products pr
  JOIN public.funnels f ON f.sub_account_id = pr.sub_account_id
    AND (f.assets ->> 'productId' = pr.id::text OR f.settings ->> 'offerProductId' = pr.id::text)
  JOIN public.funnel_steps st ON st.funnel_id = f.id AND st.sub_account_id = f.sub_account_id AND st.kind = 'page'
  JOIN public.pages pg ON pg.id = st.page_id AND pg.sub_account_id = f.sub_account_id
  WHERE pr.id = p_product
    AND jsonb_typeof(coalesce(pg.published_content, pg.content) -> 'sections') = 'array'
    AND jsonb_typeof(coalesce(pg.published_content, pg.content) -> 'theme') = 'object'
  ORDER BY f.created_at, st.position
  LIMIT 1;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.product_funnel_look(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.product_funnel_look(uuid) TO app_service;
--> statement-breakpoint
-- 2. Paid VSL: the funnel's "Book your call" delay (settings.bookAfterMinutes) is the one source of truth for its watch
--    page. A section's own unlockMinutes only counts on a watch page outside a funnel (or a funnel without the setting).
CREATE OR REPLACE FUNCTION app.vsl_watch_page(p_page uuid)
RETURNS TABLE (agency_id uuid, sub_account_id uuid, unlock_seconds int, unlock_tag text, product_id text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p.agency_id, p.sub_account_id,
    least(greatest(round(60 * coalesce(
      CASE WHEN (f.settings ->> 'bookAfterMinutes') ~ '^[0-9]{1,4}(\.[0-9]{1,20})?$' THEN (f.settings ->> 'bookAfterMinutes')::numeric END,
      CASE WHEN jsonb_typeof(s.sec -> 'unlockMinutes') = 'number' THEN (s.sec ->> 'unlockMinutes')::numeric END,
      10)), 0), 36000)::int,
    nullif(left(btrim(coalesce(s.sec ->> 'unlockTag', '')), 50), ''),
    nullif(f.settings ->> 'offerProductId', '')
  FROM public.pages p
  CROSS JOIN LATERAL (
    SELECT x AS sec FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p.published_content -> 'sections') = 'array' THEN p.published_content -> 'sections' ELSE '[]'::jsonb END) x
    WHERE x ->> 'type' = 'vsl_watch' LIMIT 1) s
  LEFT JOIN LATERAL (
    SELECT fu.settings FROM public.funnel_steps fs JOIN public.funnels fu ON fu.id = fs.funnel_id
    WHERE fs.page_id = p.id LIMIT 1) f ON true
  WHERE p.id = p_page AND p.published_content IS NOT NULL;
$$;
--> statement-breakpoint
-- 3. Signed preview links (docs/FUNNELS.md "Preview links"): a page's saved draft for someone holding a signed, expiring
--    link made by a team member (MCP get_preview_link), with no sign-in. Only that page of that account, of an account
--    that isn't deleted, plus the name and settings of the funnel it's a step of (a watch page's video and unlock time).
--    The link is checked in the app before this is called. Trusted server step.
CREATE OR REPLACE FUNCTION app.preview_page(p_page uuid, p_sub uuid)
RETURNS TABLE (id uuid, sub_account_id uuid, title text, slug text, content jsonb, published_at timestamptz, business_name text, funnel_name text, funnel_settings jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT p.id, p.sub_account_id, p.title, p.slug, p.content, p.published_at, s.name, f.name, f.settings
  FROM public.pages p
  JOIN public.sub_accounts s ON s.id = p.sub_account_id AND s.deleted_at IS NULL
  LEFT JOIN LATERAL (
    SELECT fu.name, fu.settings FROM public.funnel_steps fs JOIN public.funnels fu ON fu.id = fs.funnel_id
    WHERE fs.page_id = p.id AND fs.sub_account_id = p.sub_account_id LIMIT 1) f ON true
  WHERE p.id = p_page AND p.sub_account_id = p_sub;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.preview_page(uuid, uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.preview_page(uuid, uuid) TO app_service;
