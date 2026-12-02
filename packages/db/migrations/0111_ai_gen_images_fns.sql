-- AI generators PR C (docs/AI-GENERATORS.md): image generators (product mockups, LMS banners,
-- Meta image ads) and the media library. No rows are ever removed: assets are archived (deleted_at).

ALTER TABLE public.media_assets ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.media_assets ADD CONSTRAINT media_assets_funnel_fk FOREIGN KEY (funnel_id, sub_account_id) REFERENCES public.funnels(id, sub_account_id) ON DELETE SET NULL (funnel_id);
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.media_assets FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.media_assets FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint

-- Who may use a client account's media library: Project Studio or Pages & websites.
CREATE FUNCTION app.media_can(p_sub_account_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT p_sub_account_id IS NOT NULL AND (app.has_module(p_sub_account_id, 'project_studio') OR app.has_module(p_sub_account_id, 'funnels'));
$$;
--> statement-breakpoint
-- The client account a media file belongs to ("<sub_account_id>/...").
CREATE FUNCTION app.media_path_sub(p_name text) RETURNS uuid
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN split_part(p_name, '/', 1) ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              THEN split_part(p_name, '/', 1)::uuid END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.media_can(uuid), app.media_path_sub(text) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.media_can(uuid), app.media_path_sub(text) TO authenticated;
--> statement-breakpoint

-- People upload and organise files; generated assets are written only by the runner.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.media_assets FROM anon, authenticated;
--> statement-breakpoint
GRANT INSERT ON public.media_assets TO authenticated;
--> statement-breakpoint
GRANT UPDATE (funnel_id, folder, name, tags, deleted_at) ON public.media_assets TO authenticated;
--> statement-breakpoint
CREATE POLICY media_assets_select ON public.media_assets FOR SELECT TO authenticated USING (app.media_can(sub_account_id));
--> statement-breakpoint
CREATE POLICY media_assets_insert ON public.media_assets FOR INSERT TO authenticated
  WITH CHECK (app.media_can(sub_account_id) AND created_by = auth.uid() AND NOT generated AND job_id IS NULL AND role IS NULL AND quality IS NULL
    AND draft_path IS NULL AND deleted_at IS NULL);
--> statement-breakpoint
CREATE POLICY media_assets_update ON public.media_assets FOR UPDATE TO authenticated
  USING (app.media_can(sub_account_id)) WITH CHECK (app.media_can(sub_account_id));
--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'storage' AND tablename = 'buckets') THEN
    RAISE NOTICE 'storage schema not present; skipping media buckets';
    RETURN;
  END IF;
  -- Public read: images appear on published pages. Images only (no SVG, which can carry scripts), 15 MB.
  INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  VALUES ('media', 'media', true, 15728640, ARRAY['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
  ON CONFLICT (id) DO NOTHING;
  -- Skill asset files (layout references), written by scripts/import-ai-skills.ts and read by the runner.
  INSERT INTO storage.buckets (id, name, public, file_size_limit)
  VALUES ('ai-skills', 'ai-skills', false, 52428800)
  ON CONFLICT (id) DO NOTHING;
  CREATE POLICY media_select ON storage.objects FOR SELECT TO authenticated
    USING (bucket_id = 'media' AND app.media_can(app.media_path_sub(name)));
  CREATE POLICY media_insert ON storage.objects FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'media' AND app.media_can(app.media_path_sub(name)));
END;
$$;
--> statement-breakpoint

-- Batch jobs wait for the provider: claim skips them until run_after.
CREATE OR REPLACE FUNCTION app.ai_jobs_claim(p_limit int) RETURNS SETOF public.ai_jobs
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  RETURN QUERY
  UPDATE public.ai_jobs j SET
    state = j.state || jsonb_build_object('mode', CASE WHEN j.status = 'revising' THEN 'revise' WHEN coalesce(j.state ->> 'mode', 'done') = 'done' THEN 'run' ELSE j.state ->> 'mode' END),
    status = 'running', attempts = j.attempts + 1, started_at = coalesce(j.started_at, now()), run_after = NULL
  WHERE j.id IN (
    SELECT x.id FROM public.ai_jobs x
    WHERE (x.status IN ('queued', 'revising') OR (x.status = 'running' AND x.updated_at < now() - interval '15 minutes'))
      AND x.attempts < 8 AND (x.run_after IS NULL OR x.run_after <= now())
    ORDER BY x.updated_at LIMIT greatest(1, least(coalesce(p_limit, 2), 10))
    FOR UPDATE SKIP LOCKED)
  RETURNING j.*;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.ai_job_wait(p_job_id uuid, p_state jsonb, p_seconds int) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.ai_jobs SET state = coalesce(p_state, state), status = 'queued', attempts = 0,
    run_after = now() + make_interval(secs => greatest(30, least(coalesce(p_seconds, 120), 3600)))
  WHERE id = p_job_id AND status = 'running';
$$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.ai_job_skill_slug(p_kind text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE p_kind WHEN 'sales_copy' THEN 'cam-sales-page-copywriting' WHEN 'ad_copy' THEN 'cam-image-ad-copywriting' WHEN 'page_build' THEN 'ghl-sales-page'
    WHEN 'mockups' THEN 'cam-digital-product-mockup-creator' WHEN 'lms_banners' THEN 'cam-digital-product-mockup-creator' WHEN 'image_ads' THEN 'cam-image-ad-designer' END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.enqueue_ai_job(p_sub_account_id uuid, p_kind text, p_funnel_id uuid, p_item_id uuid, p_input jsonb) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_agency uuid; v_skill public.ai_skills; v_id uuid;
BEGIN
  SELECT agency_id INTO v_agency FROM public.sub_accounts WHERE id = p_sub_account_id;
  IF v_agency IS NULL OR NOT app.studio_can(p_sub_account_id, 'project_studio.generate') THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF p_kind NOT IN ('sales_copy', 'ad_copy', 'page_build', 'mockups', 'lms_banners', 'image_ads') OR jsonb_typeof(coalesce(p_input, '{}')) <> 'object' OR pg_column_size(p_input) > 500000 THEN
    RAISE EXCEPTION 'invalid' USING ERRCODE = '22023';
  END IF;
  PERFORM app.ai_check_budget(p_sub_account_id);
  IF p_funnel_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.funnels WHERE id = p_funnel_id AND sub_account_id = p_sub_account_id) THEN RAISE EXCEPTION 'pick one of this account''s funnels' USING ERRCODE = '22023'; END IF;
  IF p_item_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.studio_items WHERE id = p_item_id AND sub_account_id = p_sub_account_id) THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
  v_skill := app.ai_skill_for(v_agency, app.ai_job_skill_slug(p_kind));
  IF v_skill.id IS NULL THEN RAISE EXCEPTION 'the "%" skill hasn''t been imported yet', app.ai_job_skill_slug(p_kind) USING ERRCODE = '22023'; END IF;
  IF p_kind IN ('page_build', 'mockups', 'lms_banners', 'image_ads') AND p_funnel_id IS NULL THEN RAISE EXCEPTION 'pick the funnel (project) first' USING ERRCODE = '22023'; END IF;
  IF p_kind = 'page_build' AND NOT EXISTS (SELECT 1 FROM public.studio_items i JOIN public.review_requests r ON r.id = i.approved_review_id AND r.status = 'approved'
                   WHERE i.sub_account_id = p_sub_account_id AND i.funnel_id = p_funnel_id AND i.item_type = 'sales_page_copy') THEN
    RAISE EXCEPTION 'approve the sales page copy for this funnel first' USING ERRCODE = '22023';
  END IF;
  IF p_kind = 'image_ads' AND NOT EXISTS (SELECT 1 FROM public.studio_items i JOIN public.review_requests r ON r.id = i.approved_review_id AND r.status = 'approved'
                   WHERE i.sub_account_id = p_sub_account_id AND i.funnel_id = p_funnel_id AND i.item_type = 'ad_copy') THEN
    RAISE EXCEPTION 'approve the image ad copy for this funnel first' USING ERRCODE = '22023';
  END IF;
  IF p_kind = 'lms_banners' AND NOT EXISTS (SELECT 1 FROM public.ai_jobs WHERE sub_account_id = p_sub_account_id AND funnel_id = p_funnel_id AND kind = 'mockups' AND status IN ('needs_review', 'completed')) THEN
    RAISE EXCEPTION 'make the product mockups for this funnel first' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.ai_jobs (agency_id, sub_account_id, kind, skill_id, funnel_id, item_id, input, created_by)
  VALUES (v_agency, p_sub_account_id, p_kind, v_skill.id, p_funnel_id, p_item_id, coalesce(p_input, '{}'), auth.uid())
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint

-- Redo some images with feedback (only those; accepted images stay), or approve images for the
-- high-quality render (the medium draft is kept on the asset).
CREATE FUNCTION app.redo_ai_images(p_job_id uuid, p_feedback text, p_keys text[]) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE j record;
BEGIN
  SELECT * INTO j FROM public.ai_jobs WHERE id = p_job_id;
  IF NOT FOUND OR NOT app.studio_can(j.sub_account_id, 'project_studio.generate') THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF j.kind NOT IN ('mockups', 'lms_banners', 'image_ads') THEN RAISE EXCEPTION 'invalid' USING ERRCODE = '22023'; END IF;
  IF j.status NOT IN ('needs_review', 'completed', 'failed') THEN RAISE EXCEPTION 'wait until this job finishes' USING ERRCODE = '22023'; END IF;
  IF coalesce(cardinality(p_keys), 0) = 0 OR cardinality(p_keys) > 200 THEN RAISE EXCEPTION 'pick the images to redo' USING ERRCODE = '22023'; END IF;
  IF length(coalesce(p_feedback, '')) > 5000 THEN RAISE EXCEPTION 'keep the note shorter' USING ERRCODE = '22023'; END IF;
  PERFORM app.ai_check_budget(j.sub_account_id);
  UPDATE public.ai_jobs SET status = 'revising', feedback = nullif(trim(coalesce(p_feedback, '')), ''), error = NULL,
    state = state || jsonb_build_object('redo', to_jsonb(p_keys), 'hq', '[]'::jsonb)
  WHERE id = j.id;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.approve_ai_images(p_job_id uuid, p_keys text[]) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE j record;
BEGIN
  SELECT * INTO j FROM public.ai_jobs WHERE id = p_job_id;
  IF NOT FOUND OR NOT app.studio_can(j.sub_account_id, 'project_studio.generate') THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF j.kind NOT IN ('mockups', 'lms_banners', 'image_ads') THEN RAISE EXCEPTION 'invalid' USING ERRCODE = '22023'; END IF;
  IF j.status NOT IN ('needs_review', 'completed') THEN RAISE EXCEPTION 'wait until this job finishes' USING ERRCODE = '22023'; END IF;
  IF coalesce(cardinality(p_keys), 0) = 0 OR cardinality(p_keys) > 200 THEN RAISE EXCEPTION 'pick the images to approve' USING ERRCODE = '22023'; END IF;
  PERFORM app.ai_check_budget(j.sub_account_id);
  UPDATE public.ai_jobs SET status = 'revising', feedback = NULL, error = NULL, state = state || jsonb_build_object('hq', to_jsonb(p_keys), 'redo', '[]'::jsonb)
  WHERE id = j.id;
END; $$;
--> statement-breakpoint

-- The runner's view of a job now includes where the skill's asset files live.
CREATE OR REPLACE FUNCTION app.ai_job_context(p_job_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE j record; s public.ai_skills;
BEGIN
  SELECT * INTO j FROM public.ai_jobs WHERE id = p_job_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'job not found' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO s FROM public.ai_skills WHERE id = j.skill_id;
  RETURN jsonb_build_object(
    'job', to_jsonb(j),
    'account_name', (SELECT name FROM public.sub_accounts WHERE id = j.sub_account_id),
    'skill', CASE WHEN s.id IS NULL THEN NULL ELSE jsonb_build_object('slug', s.slug, 'version', s.version, 'title', s.title, 'prompt', s.system_prompt, 'references', s."references", 'storage_prefix', s.storage_prefix) END,
    'dependencies', coalesce((SELECT jsonb_agg(jsonb_build_object('slug', d.slug, 'version', d.version, 'prompt', d.system_prompt, 'references', d."references"))
       FROM unnest(coalesce(s.depends_on, '{}')) dep(slug) CROSS JOIN LATERAL (SELECT * FROM app.ai_skill_for(j.agency_id, dep.slug)) d WHERE d.id IS NOT NULL), '[]'::jsonb),
    'keys', coalesce((SELECT jsonb_object_agg(k.provider, k.encrypted_key) FROM public.agency_ai_keys k WHERE k.agency_id = j.agency_id), '{}'::jsonb),
    'routing', coalesce((SELECT jsonb_object_agg(r.job_type, jsonb_build_object('provider', r.provider, 'model', r.model)) FROM public.agency_ai_routing r WHERE r.agency_id = j.agency_id), '{}'::jsonb),
    'funnel', (SELECT jsonb_build_object('id', f.id, 'name', f.name, 'type', f.type, 'settings', f.settings, 'assets', f.assets,
        'steps', coalesce((SELECT jsonb_agg(jsonb_build_object('key', st.key, 'name', st.name, 'kind', st.kind, 'page_id', st.page_id) ORDER BY st.position) FROM public.funnel_steps st WHERE st.funnel_id = f.id), '[]'::jsonb))
      FROM public.funnels f WHERE f.id = j.funnel_id));
END; $$;
--> statement-breakpoint

-- Saves a generated image to the library. The same job and role replace the file in place; a
-- high-quality render keeps the medium draft's path in draft_path.
CREATE FUNCTION app.ai_job_save_asset(p_job_id uuid, p_role text, p_folder text, p_name text, p_path text, p_mime text, p_size int, p_width int, p_height int, p_quality text, p_hq boolean) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE j record; a record; v_id uuid;
BEGIN
  SELECT * INTO j FROM public.ai_jobs WHERE id = p_job_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'job not found' USING ERRCODE = 'P0002'; END IF;
  IF split_part(p_path, '/', 1) <> j.sub_account_id::text OR p_role !~ '^[a-z0-9_:-]{1,80}$' THEN RAISE EXCEPTION 'invalid' USING ERRCODE = '22023'; END IF;
  SELECT id, path, draft_path INTO a FROM public.media_assets WHERE job_id = j.id AND role = p_role AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 1;
  IF FOUND THEN
    UPDATE public.media_assets SET path = p_path, mime = p_mime, size_bytes = coalesce(p_size, 0), width = p_width, height = p_height, quality = p_quality,
      draft_path = CASE WHEN coalesce(p_hq, false) THEN coalesce(a.draft_path, a.path) ELSE NULL END
    WHERE id = a.id;
    RETURN a.id;
  END IF;
  INSERT INTO public.media_assets (agency_id, sub_account_id, funnel_id, folder, name, path, mime, size_bytes, width, height, tags, role, generated, job_id, quality, created_by)
  VALUES (j.agency_id, j.sub_account_id, j.funnel_id, p_folder, left(p_name, 200), p_path, p_mime, coalesce(p_size, 0), p_width, p_height,
    ARRAY[p_role, j.kind], p_role, true, j.id, p_quality, j.created_by)
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint
-- Library images the runner may use: this funnel's assets plus the account's Brand and Testimonials folders.
CREATE FUNCTION app.ai_job_funnel_assets(p_job_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'role', a.role, 'path', a.path, 'folder', a.folder, 'name', a.name, 'width', a.width, 'height', a.height,
      'quality', a.quality, 'job_id', a.job_id) ORDER BY a.created_at), '[]'::jsonb)
  FROM public.ai_jobs j JOIN public.media_assets a ON a.sub_account_id = j.sub_account_id AND a.deleted_at IS NULL
    AND (a.funnel_id = j.funnel_id OR (a.funnel_id IS NULL AND a.folder IN ('brand', 'testimonials')))
  WHERE j.id = p_job_id;
$$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.ai_job_wait(uuid, jsonb, int), app.redo_ai_images(uuid, text, text[]), app.approve_ai_images(uuid, text[]),
  app.ai_job_save_asset(uuid, text, text, text, text, text, int, int, int, text, boolean), app.ai_job_funnel_assets(uuid) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.redo_ai_images(uuid, text, text[]), app.approve_ai_images(uuid, text[]) TO authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.ai_job_wait(uuid, jsonb, int), app.ai_job_save_asset(uuid, text, text, text, text, text, int, int, int, text, boolean), app.ai_job_funnel_assets(uuid) TO app_service;
