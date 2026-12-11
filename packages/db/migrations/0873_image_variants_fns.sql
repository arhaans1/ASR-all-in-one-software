-- Stored WebP copies of Library images (docs/FUNNELS.md "Speed"): the jobs tick makes copies of each image at the page
-- widths below its own (and one at its own width), next to the original as `<path without extension>.w<width>.webp`,
-- and records the widths in media_assets.variants. Published pages then point at these copies (served from the page's
-- own domain, cached for a year) instead of resizing on the first visit.

-- The next images without copies, newest first. Only plain storage paths (letters, digits, `_ . -`, no dot segments),
-- the ones the CDN's `/_img/media/` rewrite serves. Only app_service.
CREATE FUNCTION app.image_variants_due(p_limit int DEFAULT 5)
RETURNS TABLE (id uuid, path text, mime text, width int, height int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT m.id, m.path, m.mime, m.width, m.height
  FROM public.media_assets m
  WHERE m.variants IS NULL AND m.bucket = 'media' AND m.mime IN ('image/png', 'image/jpeg', 'image/webp')
    AND m.path ~ '^[A-Za-z0-9][A-Za-z0-9_.-]*(/[A-Za-z0-9][A-Za-z0-9_.-]*)*$'
  ORDER BY m.created_at DESC
  LIMIT greatest(1, least(p_limit, 50));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.image_variants_due(int) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.image_variants_due(int) TO app_service;
--> statement-breakpoint

-- Records an image's copies (an empty list: it has none) and its size when it wasn't known. When a live page of the
-- account shows the image, its cached copy is refreshed so it picks up the new copies. Only app_service.
CREATE FUNCTION app.image_variants_save(p_id uuid, p_variants smallint[], p_width int DEFAULT NULL, p_height int DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_sub uuid;
  v_path text;
BEGIN
  UPDATE public.media_assets m
  SET variants = coalesce(p_variants, '{}'),
      width = coalesce(m.width, p_width),
      height = coalesce(m.height, p_height)
  WHERE m.id = p_id
  RETURNING m.sub_account_id, m.path INTO v_sub, v_path;
  IF v_sub IS NOT NULL AND cardinality(coalesce(p_variants, '{}')) > 0 AND EXISTS (
    SELECT 1 FROM public.pages p
    WHERE p.sub_account_id = v_sub AND p.published_content IS NOT NULL AND strpos(p.published_content::text, v_path) > 0
  ) THEN
    INSERT INTO app.public_cache_dirty (tag) VALUES ('site:' || v_sub) ON CONFLICT (tag) DO NOTHING;
  END IF;
END; $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.image_variants_save(uuid, smallint[], int, int) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.image_variants_save(uuid, smallint[], int, int) TO app_service;
--> statement-breakpoint

-- For visitors: the stored copies of the Library images a published page shows (its own account's images only, found
-- by their public storage address in the page's published content), with their sizes. Nothing for an unpublished page
-- or an archived account.
CREATE FUNCTION app.page_image_variants(p_page_id uuid)
RETURNS TABLE (path text, width int, height int, variants smallint[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT m.path, m.width, m.height, m.variants
  FROM public.pages p
  CROSS JOIN LATERAL (
    SELECT DISTINCT x[1] AS path
    FROM regexp_matches(p.published_content::text, '/storage/v1/object/public/media/([A-Za-z0-9/_.-]+\.(?:jpe?g|png|webp))', 'gi') AS x
  ) u
  JOIN public.media_assets m ON m.sub_account_id = p.sub_account_id AND m.bucket = 'media' AND m.path = u.path
  WHERE p.id = p_page_id AND p.published_content IS NOT NULL AND app.sub_account_live(p.sub_account_id)
    AND cardinality(m.variants) > 0
  LIMIT 300;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.page_image_variants(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.page_image_variants(uuid) TO anon, authenticated, app_service;
