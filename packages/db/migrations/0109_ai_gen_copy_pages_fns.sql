-- AI generators, PR B: skill library (versioned; owner-only edits), the job queue and runner,
-- structured copy documents with version history, and page builds into draft funnel pages.
-- See docs/AI-GENERATORS.md.

-- ── Permission: only the agency owner edits skills ─────────────────────────────────────
INSERT INTO public.permissions (key, module, level, label, is_sensitive, superadmin_only)
VALUES ('ai_skills.manage', 'ai_skills', 'agency', 'Edit AI generator skills (owner only)', true, false)
ON CONFLICT (key) DO UPDATE SET label = excluded.label, is_sensitive = excluded.is_sensitive;
--> statement-breakpoint
INSERT INTO public.role_permissions (role_id, permission_key)
SELECT r.id, 'ai_skills.manage' FROM public.roles r WHERE r.key = 'agency_owner' AND r.agency_id IS NULL
ON CONFLICT DO NOTHING;
--> statement-breakpoint

ALTER TABLE public.studio_items ADD CONSTRAINT studio_items_funnel_fk FOREIGN KEY (funnel_id, sub_account_id) REFERENCES public.funnels(id, sub_account_id) ON DELETE SET NULL (funnel_id);
--> statement-breakpoint
ALTER TABLE public.ai_jobs ADD CONSTRAINT ai_jobs_funnel_fk FOREIGN KEY (funnel_id, sub_account_id) REFERENCES public.funnels(id, sub_account_id) ON DELETE SET NULL (funnel_id);
--> statement-breakpoint
ALTER TABLE public.ai_jobs ADD CONSTRAINT ai_jobs_item_fk FOREIGN KEY (item_id, sub_account_id) REFERENCES public.studio_items(id, sub_account_id) ON DELETE SET NULL (item_id);
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.ai_jobs FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.ai_skills FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OF status, feedback, error, item_id OR DELETE ON public.ai_jobs FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR DELETE ON public.studio_item_versions FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.ai_skills ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.ai_jobs ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE public.studio_item_versions ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON public.ai_skills, public.ai_jobs, public.studio_item_versions FROM anon, authenticated;
--> statement-breakpoint
-- The team can see (and run) the agency's skills; only owners change them, through the functions.
-- Editors also save an item's structured data (the CAM inputs document, edited generated copy).
GRANT UPDATE (data, funnel_id) ON public.studio_items TO authenticated;
--> statement-breakpoint
CREATE POLICY ai_skills_select ON public.ai_skills FOR SELECT TO authenticated
  USING (agency_id IS NULL OR app.is_agency_member(agency_id) OR app.is_platform_owner());
--> statement-breakpoint
CREATE POLICY ai_jobs_select ON public.ai_jobs FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'project_studio'));
--> statement-breakpoint
CREATE POLICY studio_item_versions_select ON public.studio_item_versions FOR SELECT TO authenticated USING (app.has_module(sub_account_id, 'project_studio'));
--> statement-breakpoint

-- ── Version history: every change to an item's copy keeps the previous version ─────────────
CREATE FUNCTION app.studio_keep_version() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.title IS DISTINCT FROM OLD.title OR NEW.content IS DISTINCT FROM OLD.content OR NEW.data IS DISTINCT FROM OLD.data THEN
    INSERT INTO public.studio_item_versions (agency_id, sub_account_id, item_id, version, title, content, data, created_by)
    VALUES (OLD.agency_id, OLD.sub_account_id, OLD.id,
      coalesce((SELECT max(v.version) FROM public.studio_item_versions v WHERE v.item_id = OLD.id), 0) + 1,
      OLD.title, OLD.content, OLD.data, auth.uid());
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE TRIGGER keep_version BEFORE UPDATE OF title, content, data ON public.studio_items FOR EACH ROW EXECUTE FUNCTION app.studio_keep_version();
--> statement-breakpoint
-- Restore an earlier version (the current one is kept as a version too).
CREATE FUNCTION app.restore_studio_version(p_item_id uuid, p_version int) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE i record; v record;
BEGIN
  SELECT * INTO i FROM public.studio_items WHERE id = p_item_id;
  IF NOT FOUND OR NOT app.studio_can(i.sub_account_id, 'project_studio.edit') THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  SELECT * INTO v FROM public.studio_item_versions WHERE item_id = p_item_id AND version = p_version;
  IF NOT FOUND THEN RAISE EXCEPTION 'version not found' USING ERRCODE = 'P0002'; END IF;
  UPDATE public.studio_items SET title = v.title, content = v.content, data = v.data WHERE id = p_item_id;
END; $$;
--> statement-breakpoint

-- Send for review now freezes the structured data with the copy.
CREATE OR REPLACE FUNCTION app.send_for_review(p_item_id uuid, p_message text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE i record; v_id uuid;
BEGIN
  SELECT * INTO i FROM public.studio_items WHERE id = p_item_id;
  IF NOT FOUND OR NOT app.studio_can(i.sub_account_id, 'project_studio.send_for_review') THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF jsonb_array_length(i.content -> 'blocks') = 0 THEN RAISE EXCEPTION 'add some content first' USING ERRCODE = '22023'; END IF;
  UPDATE public.review_requests SET status = 'cancelled' WHERE item_type = i.item_type AND item_id = i.id AND status = 'in_review';
  INSERT INTO public.review_requests (agency_id, sub_account_id, item_type, item_id, title, content, data, message, requested_by)
  VALUES (i.agency_id, i.sub_account_id, i.item_type, i.id, i.title, i.content, i.data, nullif(left(trim(coalesce(p_message, '')), 2000), ''), auth.uid())
  RETURNING id INTO v_id;
  UPDATE public.studio_items SET status = 'in_review' WHERE id = i.id;
  RETURN v_id;
END; $$;
--> statement-breakpoint
-- Approved content for signed-in callers (the job runner reads it through app.ai_job_approved_doc).
CREATE OR REPLACE FUNCTION app.approved_content(p_item_type text, p_item_id uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT r.content FROM public.studio_items i JOIN public.review_requests r ON r.id = i.approved_review_id AND r.status = 'approved'
  WHERE i.item_type = p_item_type AND i.id = p_item_id AND app.has_module(i.sub_account_id, 'project_studio');
$$;
--> statement-breakpoint
REVOKE EXECUTE ON FUNCTION app.approved_content(text, uuid) FROM app_service;
--> statement-breakpoint

-- ── Skills ─────────────────────────────────────────────────────────────────────────────
-- The skill a job uses: the agency's latest active version, else the platform's.
CREATE FUNCTION app.ai_skill_for(p_agency_id uuid, p_slug text) RETURNS public.ai_skills
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT * FROM public.ai_skills s WHERE s.slug = p_slug AND s.status = 'active' AND (s.agency_id = p_agency_id OR s.agency_id IS NULL)
  ORDER BY (s.agency_id IS NULL), s.version DESC LIMIT 1;
$$;
--> statement-breakpoint
-- Save a new version of a skill (p_agency_id null: the platform default, platform owner only).
CREATE FUNCTION app.save_ai_skill(p_agency_id uuid, p_slug text, p_title text, p_kind text, p_job_type text, p_prompt text, p_references jsonb, p_depends_on text[], p_storage_prefix text) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_version int; v_id uuid;
BEGIN
  IF p_agency_id IS NULL AND NOT app.is_platform_owner() THEN RAISE EXCEPTION 'only the platform owner changes the default skills' USING ERRCODE = '42501'; END IF;
  IF p_agency_id IS NOT NULL AND NOT (app.is_platform_owner() OR app.can_agency(p_agency_id, 'ai_skills.manage')) THEN RAISE EXCEPTION 'only the agency owner edits skills' USING ERRCODE = '42501'; END IF;
  IF length(trim(coalesce(p_prompt, ''))) < 20 OR length(p_prompt) > 400000 OR jsonb_typeof(coalesce(p_references, '[]')) <> 'array' OR pg_column_size(p_references) > 2000000 THEN
    RAISE EXCEPTION 'invalid skill' USING ERRCODE = '22023';
  END IF;
  SELECT coalesce(max(version), 0) + 1 INTO v_version FROM public.ai_skills WHERE agency_id IS NOT DISTINCT FROM p_agency_id AND slug = p_slug;
  INSERT INTO public.ai_skills (agency_id, slug, title, kind, job_type, system_prompt, "references", depends_on, storage_prefix, version, created_by)
  VALUES (p_agency_id, p_slug, left(trim(p_title), 200), p_kind, p_job_type, p_prompt, coalesce(p_references, '[]'), coalesce(p_depends_on, '{}'),
    coalesce(p_storage_prefix, 'ai-skills/' || p_slug || '/v' || v_version || '/'), v_version, auth.uid())
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint

-- ── Jobs (signed in) ───────────────────────────────────────────────────────────────────
CREATE FUNCTION app.ai_job_skill_slug(p_kind text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE p_kind WHEN 'sales_copy' THEN 'cam-sales-page-copywriting' WHEN 'ad_copy' THEN 'cam-image-ad-copywriting' WHEN 'page_build' THEN 'ghl-sales-page' END;
$$;
--> statement-breakpoint
CREATE FUNCTION app.enqueue_ai_job(p_sub_account_id uuid, p_kind text, p_funnel_id uuid, p_item_id uuid, p_input jsonb) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_agency uuid; v_skill public.ai_skills; v_id uuid;
BEGIN
  SELECT agency_id INTO v_agency FROM public.sub_accounts WHERE id = p_sub_account_id;
  IF v_agency IS NULL OR NOT app.studio_can(p_sub_account_id, 'project_studio.generate') THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF p_kind NOT IN ('sales_copy', 'ad_copy', 'page_build') OR jsonb_typeof(coalesce(p_input, '{}')) <> 'object' OR pg_column_size(p_input) > 500000 THEN RAISE EXCEPTION 'invalid' USING ERRCODE = '22023'; END IF;
  PERFORM app.ai_check_budget(p_sub_account_id);
  IF p_funnel_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.funnels WHERE id = p_funnel_id AND sub_account_id = p_sub_account_id) THEN RAISE EXCEPTION 'pick one of this account''s funnels' USING ERRCODE = '22023'; END IF;
  IF p_item_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM public.studio_items WHERE id = p_item_id AND sub_account_id = p_sub_account_id) THEN RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002'; END IF;
  v_skill := app.ai_skill_for(v_agency, app.ai_job_skill_slug(p_kind));
  IF v_skill.id IS NULL THEN RAISE EXCEPTION 'the "%" skill hasn''t been imported yet', app.ai_job_skill_slug(p_kind) USING ERRCODE = '22023'; END IF;
  IF p_kind = 'page_build' THEN
    IF p_funnel_id IS NULL THEN RAISE EXCEPTION 'pick the funnel to build' USING ERRCODE = '22023'; END IF;
    IF NOT EXISTS (SELECT 1 FROM public.studio_items i JOIN public.review_requests r ON r.id = i.approved_review_id AND r.status = 'approved'
                   WHERE i.sub_account_id = p_sub_account_id AND i.funnel_id = p_funnel_id AND i.item_type = 'sales_page_copy') THEN
      RAISE EXCEPTION 'approve the sales page copy for this funnel first' USING ERRCODE = '22023';
    END IF;
  END IF;
  INSERT INTO public.ai_jobs (agency_id, sub_account_id, kind, skill_id, funnel_id, item_id, input, created_by)
  VALUES (v_agency, p_sub_account_id, p_kind, v_skill.id, p_funnel_id, p_item_id, coalesce(p_input, '{}'), auth.uid())
  RETURNING id INTO v_id;
  RETURN v_id;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.revise_ai_job(p_job_id uuid, p_feedback text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE j record;
BEGIN
  SELECT * INTO j FROM public.ai_jobs WHERE id = p_job_id;
  IF NOT FOUND OR NOT app.studio_can(j.sub_account_id, 'project_studio.generate') THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  IF j.status NOT IN ('needs_review', 'completed', 'failed') THEN RAISE EXCEPTION 'wait until this job finishes' USING ERRCODE = '22023'; END IF;
  IF length(trim(coalesce(p_feedback, ''))) = 0 OR length(p_feedback) > 5000 THEN RAISE EXCEPTION 'say what to change' USING ERRCODE = '22023'; END IF;
  PERFORM app.ai_check_budget(j.sub_account_id);
  UPDATE public.ai_jobs SET status = 'revising', feedback = trim(p_feedback), error = NULL WHERE id = j.id;
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.cancel_ai_job(p_job_id uuid) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE j record;
BEGIN
  SELECT * INTO j FROM public.ai_jobs WHERE id = p_job_id;
  IF NOT FOUND OR NOT app.studio_can(j.sub_account_id, 'project_studio.generate') THEN RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501'; END IF;
  UPDATE public.ai_jobs SET status = 'cancelled', finished_at = now() WHERE id = j.id AND status IN ('queued', 'running', 'revising', 'needs_review');
END; $$;
--> statement-breakpoint

-- ── The job runner (trusted, app_service) ────────────────────────────────────────────────
-- Claim jobs to work on: queued or revising, or running but stalled (a crashed step).
CREATE FUNCTION app.ai_jobs_claim(p_limit int) RETURNS SETOF public.ai_jobs
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  RETURN QUERY
  UPDATE public.ai_jobs j SET
    state = j.state || jsonb_build_object('mode', CASE WHEN j.status = 'revising' THEN 'revise' WHEN coalesce(j.state ->> 'mode', 'done') = 'done' THEN 'run' ELSE j.state ->> 'mode' END),
    status = 'running', attempts = j.attempts + 1, started_at = coalesce(j.started_at, now())
  WHERE j.id IN (
    SELECT x.id FROM public.ai_jobs x
    WHERE (x.status IN ('queued', 'revising') OR (x.status = 'running' AND x.updated_at < now() - interval '15 minutes'))
      AND x.attempts < 8
    ORDER BY x.updated_at LIMIT greatest(1, least(coalesce(p_limit, 2), 10))
    FOR UPDATE SKIP LOCKED)
  RETURNING j.*;
END; $$;
--> statement-breakpoint
-- What a job needs: its skill (and the skills it depends on), the agency's keys and routing.
CREATE FUNCTION app.ai_job_context(p_job_id uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE j record; s public.ai_skills;
BEGIN
  SELECT * INTO j FROM public.ai_jobs WHERE id = p_job_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'job not found' USING ERRCODE = 'P0002'; END IF;
  SELECT * INTO s FROM public.ai_skills WHERE id = j.skill_id;
  RETURN jsonb_build_object(
    'job', to_jsonb(j),
    'account_name', (SELECT name FROM public.sub_accounts WHERE id = j.sub_account_id),
    'skill', CASE WHEN s.id IS NULL THEN NULL ELSE jsonb_build_object('slug', s.slug, 'version', s.version, 'title', s.title, 'prompt', s.system_prompt, 'references', s."references") END,
    'dependencies', coalesce((SELECT jsonb_agg(jsonb_build_object('slug', d.slug, 'version', d.version, 'prompt', d.system_prompt, 'references', d."references"))
       FROM unnest(coalesce(s.depends_on, '{}')) dep(slug) CROSS JOIN LATERAL (SELECT * FROM app.ai_skill_for(j.agency_id, dep.slug)) d WHERE d.id IS NOT NULL), '[]'::jsonb),
    'keys', coalesce((SELECT jsonb_object_agg(k.provider, k.encrypted_key) FROM public.agency_ai_keys k WHERE k.agency_id = j.agency_id), '{}'::jsonb),
    'routing', coalesce((SELECT jsonb_object_agg(r.job_type, jsonb_build_object('provider', r.provider, 'model', r.model)) FROM public.agency_ai_routing r WHERE r.agency_id = j.agency_id), '{}'::jsonb),
    'funnel', (SELECT jsonb_build_object('id', f.id, 'name', f.name, 'type', f.type, 'settings', f.settings, 'assets', f.assets,
        'steps', coalesce((SELECT jsonb_agg(jsonb_build_object('key', st.key, 'name', st.name, 'kind', st.kind, 'page_id', st.page_id) ORDER BY st.position) FROM public.funnel_steps st WHERE st.funnel_id = f.id), '[]'::jsonb))
      FROM public.funnels f WHERE f.id = j.funnel_id));
END; $$;
--> statement-breakpoint
CREATE FUNCTION app.ai_job_progress(p_job_id uuid, p_state jsonb) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.ai_jobs SET state = coalesce(p_state, state) WHERE id = p_job_id AND status = 'running';
$$;
--> statement-breakpoint
-- Log one call of a job (charged to the person who started it). blocked: the month's cap is reached.
CREATE FUNCTION app.ai_job_record_usage(p_job_id uuid, p_job_type text, p_provider text, p_model text, p_in int, p_out int, p_cache_read int, p_cache_write int, p_images int, p_quality text, p_batch boolean) RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE j record; v_price public.ai_price_book; v_cost numeric; v_spend numeric; v_cap numeric; v_month text := to_char(now() AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM'); v_warn boolean;
BEGIN
  SELECT * INTO j FROM public.ai_jobs WHERE id = p_job_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'job not found' USING ERRCODE = 'P0002'; END IF;
  v_price := app.ai_price(j.agency_id, p_provider, p_model);
  v_cost := CASE WHEN v_price.id IS NULL THEN 0 ELSE app.ai_cost(v_price, p_in, p_out, p_cache_read, p_cache_write, p_images, p_quality, coalesce(p_batch, false)) END;
  INSERT INTO public.ai_usage_events (agency_id, sub_account_id, job_id, project_id, user_id, job_type, provider, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
    image_count, quality, batch, cost_usd, price_id)
  VALUES (j.agency_id, j.sub_account_id, j.id, j.funnel_id, j.created_by, p_job_type, p_provider, p_model, coalesce(p_in, 0), coalesce(p_out, 0), coalesce(p_cache_read, 0), coalesce(p_cache_write, 0),
    coalesce(p_images, 0), p_quality, CASE WHEN p_batch THEN 1 ELSE 0 END, v_cost, v_price.id);
  UPDATE public.ai_jobs SET cost_usd = cost_usd + v_cost WHERE id = j.id;
  v_spend := app.ai_month_spend(j.sub_account_id);
  SELECT monthly_cap_usd INTO v_cap FROM public.ai_budgets WHERE sub_account_id = j.sub_account_id;
  IF v_cap IS NOT NULL AND v_spend >= v_cap * 0.8 THEN
    UPDATE public.ai_budgets SET warned_month = v_month WHERE sub_account_id = j.sub_account_id AND warned_month IS DISTINCT FROM v_month RETURNING true INTO v_warn;
  END IF;
  RETURN jsonb_build_object('cost', v_cost, 'spend', v_spend, 'cap', v_cap, 'warn_now', coalesce(v_warn, false), 'blocked', coalesce(v_cap IS NOT NULL AND v_spend >= v_cap, false),
    'recipients', CASE WHEN coalesce(v_warn, false) THEN (SELECT coalesce(jsonb_agg(DISTINCT p.email), '[]') FROM public.memberships m
        JOIN public.role_permissions rp ON rp.role_id = m.role_id AND rp.permission_key = 'billing.manage' JOIN public.profiles p ON p.id = m.user_id
        WHERE m.agency_id = j.agency_id AND m.sub_account_id IS NULL AND m.status = 'active' AND p.email IS NOT NULL) ELSE '[]'::jsonb END);
END; $$;
--> statement-breakpoint
-- Out of time mid-job: back in the queue (its progress is kept in state).
CREATE FUNCTION app.ai_job_requeue(p_job_id uuid) RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.ai_jobs SET status = 'queued' WHERE id = p_job_id AND status = 'running';
$$;
--> statement-breakpoint
CREATE FUNCTION app.ai_job_finish(p_job_id uuid, p_status text, p_output jsonb, p_error text) RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_status NOT IN ('needs_review', 'completed', 'failed') THEN RAISE EXCEPTION 'invalid' USING ERRCODE = '22023'; END IF;
  UPDATE public.ai_jobs SET status = p_status, output = coalesce(p_output, output), error = left(p_error, 2000), finished_at = now()
  WHERE id = p_job_id AND status = 'running';
END; $$;
--> statement-breakpoint
-- Save a job's document (a Project Studio item, always a draft; a revision adds a version).
CREATE FUNCTION app.ai_job_save_doc(p_job_id uuid, p_item_type text, p_title text, p_content jsonb, p_data jsonb) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE j record; v_id uuid;
BEGIN
  SELECT * INTO j FROM public.ai_jobs WHERE id = p_job_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'job not found' USING ERRCODE = 'P0002'; END IF;
  IF NOT app.studio_valid_content(p_content) THEN RAISE EXCEPTION 'invalid content' USING ERRCODE = '22023'; END IF;
  IF j.item_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.studio_items WHERE id = j.item_id) THEN
    UPDATE public.studio_items SET title = left(p_title, 200), content = p_content, data = p_data, status = 'draft' WHERE id = j.item_id RETURNING id INTO v_id;
  ELSE
    INSERT INTO public.studio_items (agency_id, sub_account_id, item_type, title, content, data, funnel_id, created_by)
    VALUES (j.agency_id, j.sub_account_id, p_item_type, left(p_title, 200), p_content, p_data, j.funnel_id, j.created_by) RETURNING id INTO v_id;
    UPDATE public.ai_jobs SET item_id = v_id WHERE id = j.id;
  END IF;
  RETURN v_id;
END; $$;
--> statement-breakpoint
-- The approved (frozen) document of a type for the job's funnel: what downstream builds read. Never a draft.
CREATE FUNCTION app.ai_job_approved_doc(p_job_id uuid, p_item_type text) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object('item_id', i.id, 'review_id', r.id, 'title', r.title, 'content', r.content, 'data', r.data)
  FROM public.ai_jobs j JOIN public.studio_items i ON i.sub_account_id = j.sub_account_id AND i.funnel_id = j.funnel_id AND i.item_type = p_item_type
  JOIN public.review_requests r ON r.id = i.approved_review_id AND r.status = 'approved'
  WHERE j.id = p_job_id ORDER BY r.decided_at DESC LIMIT 1;
$$;
--> statement-breakpoint
-- Write a built page into the job's funnel step: the DRAFT only (content). Never publishes.
CREATE FUNCTION app.ai_job_write_page(p_job_id uuid, p_step_key text, p_title text, p_content jsonb) RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE j record; v_page uuid;
BEGIN
  SELECT * INTO j FROM public.ai_jobs WHERE id = p_job_id;
  IF NOT FOUND OR j.funnel_id IS NULL THEN RAISE EXCEPTION 'job not found' USING ERRCODE = 'P0002'; END IF;
  SELECT st.page_id INTO v_page FROM public.funnel_steps st WHERE st.funnel_id = j.funnel_id AND st.key = p_step_key AND st.kind = 'page' AND st.page_id IS NOT NULL;
  IF v_page IS NULL THEN RAISE EXCEPTION 'this funnel has no "%" page', p_step_key USING ERRCODE = '22023'; END IF;
  IF jsonb_typeof(p_content -> 'sections') <> 'array' OR pg_column_size(p_content) > 2000000 THEN RAISE EXCEPTION 'invalid page' USING ERRCODE = '22023'; END IF;
  UPDATE public.pages SET content = p_content, title = left(coalesce(nullif(p_title, ''), title), 200) WHERE id = v_page AND sub_account_id = j.sub_account_id;
  RETURN v_page;
END; $$;
--> statement-breakpoint

REVOKE ALL ON FUNCTION app.studio_keep_version(), app.restore_studio_version(uuid, int), app.ai_skill_for(uuid, text), app.save_ai_skill(uuid, text, text, text, text, text, jsonb, text[], text),
  app.ai_job_skill_slug(text), app.enqueue_ai_job(uuid, text, uuid, uuid, jsonb), app.revise_ai_job(uuid, text), app.cancel_ai_job(uuid), app.ai_jobs_claim(int), app.ai_job_context(uuid),
  app.ai_job_progress(uuid, jsonb), app.ai_job_requeue(uuid), app.ai_job_record_usage(uuid, text, text, text, int, int, int, int, int, text, boolean), app.ai_job_finish(uuid, text, jsonb, text),
  app.ai_job_save_doc(uuid, text, text, jsonb, jsonb), app.ai_job_approved_doc(uuid, text), app.ai_job_write_page(uuid, text, text, jsonb) FROM public;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.restore_studio_version(uuid, int), app.save_ai_skill(uuid, text, text, text, text, text, jsonb, text[], text), app.enqueue_ai_job(uuid, text, uuid, uuid, jsonb),
  app.revise_ai_job(uuid, text), app.cancel_ai_job(uuid) TO authenticated;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.ai_jobs_claim(int), app.ai_job_context(uuid), app.ai_job_progress(uuid, jsonb), app.ai_job_requeue(uuid), app.ai_job_record_usage(uuid, text, text, text, int, int, int, int, int, text, boolean),
  app.ai_job_finish(uuid, text, jsonb, text), app.ai_job_save_doc(uuid, text, text, jsonb, jsonb), app.ai_job_approved_doc(uuid, text), app.ai_job_write_page(uuid, text, text, jsonb) TO app_service;
