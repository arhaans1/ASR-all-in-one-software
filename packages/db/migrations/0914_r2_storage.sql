-- Library files in Cloudflare R2 (docs/R2.md). media_assets.storage says where a file is kept: "supabase" (Supabase
-- Storage, every file so far) or "r2" (R2's public bucket for images and videos, private bucket for documents, same
-- path). New uploads go to R2 once its settings are on the server; nothing already stored moves.
ALTER TABLE "media_assets" ADD COLUMN "storage" text DEFAULT 'supabase' NOT NULL;--> statement-breakpoint
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_storage_check" CHECK ("media_assets"."storage" in ('supabase', 'r2'));--> statement-breakpoint

-- For the jobs tick's purge of R2 files left by deleted agencies and client accounts (like app.orphan_storage_files,
-- 0465, for Supabase Storage): of the top folders found in an R2 bucket, the ids that are neither a client account
-- nor an agency any more. Only app_service.
CREATE FUNCTION app.orphan_place_ids(p_ids uuid[]) RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT DISTINCT i
    FROM unnest(coalesce(p_ids, '{}')) AS i
   WHERE i IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.sub_accounts s WHERE s.id = i)
     AND NOT EXISTS (SELECT 1 FROM public.agencies a WHERE a.id = i)
   LIMIT 1000;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.orphan_place_ids(uuid[]) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.orphan_place_ids(uuid[]) TO app_service;
--> statement-breakpoint

-- 0111's, with where each file is kept, so the page builder links R2 images at their R2 address.
CREATE OR REPLACE FUNCTION app.ai_job_funnel_assets(p_job_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'role', a.role, 'path', a.path, 'storage', a.storage, 'folder', a.folder, 'name', a.name, 'width', a.width, 'height', a.height,
      'quality', a.quality, 'job_id', a.job_id) ORDER BY a.created_at), '[]'::jsonb)
  FROM public.ai_jobs j JOIN public.media_assets a ON a.sub_account_id = j.sub_account_id AND a.deleted_at IS NULL
    AND (a.funnel_id = j.funnel_id OR (a.funnel_id IS NULL AND a.folder IN ('brand', 'testimonials')))
  WHERE j.id = p_job_id;
$$;
--> statement-breakpoint

-- 0873's, for files in Supabase Storage only: the stored WebP copies are written next to the original there. R2
-- images are resized on a visit by /api/thumb instead (kept by the CDN), like images without copies.
CREATE OR REPLACE FUNCTION app.image_variants_due(p_limit int DEFAULT 5)
RETURNS TABLE (id uuid, path text, mime text, width int, height int)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT m.id, m.path, m.mime, m.width, m.height
  FROM public.media_assets m
  WHERE m.variants IS NULL AND m.bucket = 'media' AND m.storage = 'supabase' AND m.mime IN ('image/png', 'image/jpeg', 'image/webp')
    AND m.path ~ '^[A-Za-z0-9][A-Za-z0-9_.-]*(/[A-Za-z0-9][A-Za-z0-9_.-]*)*$'
  ORDER BY m.created_at DESC
  LIMIT greatest(1, least(p_limit, 50));
$$;
