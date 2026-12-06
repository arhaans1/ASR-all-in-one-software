-- Onboarding intake A3 (docs/PROJECTS.md): the client uploads their logo, photos and testimonials from the
-- onboarding form straight into the media library ("brand" and "testimonials" folders). Clients usually have only
-- the Client onboarding module, which doesn't open the media library (app.media_can), so this adds a narrow path:
-- files tagged "onboarding" in those two folders, readable by the client and the team, and removable (archived)
-- only by the person who added them. Nothing else in the library changes for them.

-- May this person add an onboarding file at this Storage path ("<account>/<brand|testimonials>/<file>")?
CREATE FUNCTION app.onboarding_upload_can(p_name text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT app.media_path_sub(p_name) IS NOT NULL
    AND split_part(p_name, '/', 2) IN ('brand', 'testimonials')
    AND split_part(p_name, '/', 3) <> '' AND split_part(p_name, '/', 4) = ''
    AND app.has_module(app.media_path_sub(p_name), 'onboarding');
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.onboarding_upload_can(text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.onboarding_upload_can(text) TO authenticated;
--> statement-breakpoint

-- Library rows. These policies sit next to the media library's own (permissive, so either one lets a row through).
CREATE POLICY media_assets_onboarding_select ON public.media_assets FOR SELECT TO authenticated
  USING ('onboarding' = ANY (tags) AND folder IN ('brand', 'testimonials')
    AND (app.has_module(sub_account_id, 'onboarding') OR app.has_module(sub_account_id, 'projects')));
--> statement-breakpoint
CREATE POLICY media_assets_onboarding_insert ON public.media_assets FOR INSERT TO authenticated
  WITH CHECK ('onboarding' = ANY (tags) AND folder IN ('brand', 'testimonials') AND split_part(path, '/', 2) = folder
    AND app.has_module(sub_account_id, 'onboarding') AND created_by = (SELECT auth.uid())
    AND NOT generated AND job_id IS NULL AND role IS NULL AND quality IS NULL AND draft_path IS NULL AND deleted_at IS NULL
    AND funnel_id IS NULL);
--> statement-breakpoint
CREATE POLICY media_assets_onboarding_update ON public.media_assets FOR UPDATE TO authenticated
  USING ('onboarding' = ANY (tags) AND created_by = (SELECT auth.uid()) AND app.has_module(sub_account_id, 'onboarding'))
  WITH CHECK ('onboarding' = ANY (tags) AND folder IN ('brand', 'testimonials') AND split_part(path, '/', 2) = folder
    AND created_by = (SELECT auth.uid()) AND app.has_module(sub_account_id, 'onboarding') AND funnel_id IS NULL);
--> statement-breakpoint

-- The files themselves, in the public "media" bucket (images and MP4/MOV videos only, set by the bucket).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'storage' AND tablename = 'objects') THEN
    RAISE NOTICE 'storage schema not present; skipping onboarding upload policies';
    RETURN;
  END IF;
  CREATE POLICY media_onboarding_select ON storage.objects FOR SELECT TO authenticated
    USING (bucket_id = 'media' AND app.onboarding_upload_can(name));
  CREATE POLICY media_onboarding_insert ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'media' AND app.onboarding_upload_can(name));
END;
$$;
