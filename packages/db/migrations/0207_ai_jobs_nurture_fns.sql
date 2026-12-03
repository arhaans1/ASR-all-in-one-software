-- Nurture sequences generator (docs/AI-GENERATORS.md "Nurture sequences"): the 'nurture' job kind runs the
-- cam-nurture-sequence-creator skill. Same checks as the other copy generators (project_studio.generate, budget, skill
-- imported); it doesn't need a funnel.
CREATE OR REPLACE FUNCTION app.ai_job_skill_slug(p_kind text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE p_kind WHEN 'sales_copy' THEN 'cam-sales-page-copywriting' WHEN 'ad_copy' THEN 'cam-image-ad-copywriting' WHEN 'page_build' THEN 'ghl-sales-page'
    WHEN 'mockups' THEN 'cam-digital-product-mockup-creator' WHEN 'lms_banners' THEN 'cam-digital-product-mockup-creator' WHEN 'image_ads' THEN 'cam-image-ad-designer' WHEN 'nurture' THEN 'cam-nurture-sequence-creator' END;
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.enqueue_ai_job(p_sub_account_id uuid, p_kind text, p_funnel_id uuid, p_item_id uuid, p_input jsonb) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_agency uuid; v_skill public.ai_skills; v_id uuid;
BEGIN
  SELECT agency_id INTO v_agency FROM public.sub_accounts WHERE id = p_sub_account_id;
  IF v_agency IS NULL OR NOT app.studio_can(p_sub_account_id, 'project_studio.generate') THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF p_kind NOT IN ('sales_copy', 'ad_copy', 'page_build', 'mockups', 'lms_banners', 'image_ads', 'nurture') OR jsonb_typeof(coalesce(p_input, '{}')) <> 'object' OR pg_column_size(p_input) > 500000 THEN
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
