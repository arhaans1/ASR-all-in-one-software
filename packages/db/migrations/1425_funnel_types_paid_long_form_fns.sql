-- Paid long-form call booking ("paid_long_form_call") joins the built-in funnel types (docs/ONBOARDING-REVAMP.md
-- "Built-in funnel types", docs/FUNNELS.md "Paid long-form call booking"). Additive: no rows change, and projects
-- already launched keep their tasks.
-- * app.funnel_type_check: 1212's check, with the new key in the built-in list (an agency that customised its list
--   can add it with its built-in key).
-- * app.funnel_type_ok: the built-in list an agency uses before it customises gains the new key, and Lead generation
--   and Start from scratch, which 0636 added to the list but not here (so set_funnel_type refused them).
CREATE OR REPLACE FUNCTION app.funnel_type_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_phase jsonb; v_task jsonb; v_names text[]; v_i int := 0; v_dep text; v_at int;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.key NOT IN ('free_webinar', 'paid_webinar', 'vsl_call', 'paid_vsl_call', 'long_form_call', 'paid_long_form_call', 'cam', 'lead_magnet', 'lead_gen', 'blank')
      AND NEW.key !~ '^agency_[a-z0-9_]{1,60}$' THEN
      RAISE EXCEPTION 'a new funnel type''s key starts with agency_' USING ERRCODE = '22023';
    END IF;
    IF (SELECT count(*) FROM public.agency_funnel_types WHERE agency_id = NEW.agency_id) >= 50 THEN
      RAISE EXCEPTION 'up to 50 funnel types' USING ERRCODE = '22023';
    END IF;
  ELSIF NEW.key IS DISTINCT FROM OLD.key OR NEW.agency_id IS DISTINCT FROM OLD.agency_id THEN
    RAISE EXCEPTION 'a funnel type''s key can''t change (rename it instead)' USING ERRCODE = '22023';
  END IF;
  IF length(btrim(NEW.name)) NOT BETWEEN 1 AND 80 OR length(btrim(NEW.project_name)) NOT BETWEEN 1 AND 120 THEN
    RAISE EXCEPTION 'name the funnel type (up to 80 characters) and its project (up to 120)' USING ERRCODE = '22023';
  END IF;
  IF NEW.builder_type IS NOT NULL AND NEW.builder_type !~ '^[a-z][a-z0-9_]{1,40}$' THEN
    RAISE EXCEPTION 'unknown funnel builder type' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(NEW.template) > 30 THEN RAISE EXCEPTION 'up to 30 phases' USING ERRCODE = '22023'; END IF;
  -- Every task's name in template order, for "depends on" (an earlier task, named once).
  SELECT coalesce(array_agg(btrim(t->>'name') ORDER BY p.ord, t_ord), '{}') INTO v_names
  FROM jsonb_array_elements(CASE WHEN jsonb_typeof(NEW.template) = 'array' THEN NEW.template ELSE '[]' END) WITH ORDINALITY p(ph, ord),
    jsonb_array_elements(CASE WHEN jsonb_typeof(p.ph->'tasks') = 'array' THEN p.ph->'tasks' ELSE '[]' END) WITH ORDINALITY x(t, t_ord);
  FOR v_phase IN SELECT * FROM jsonb_array_elements(NEW.template) LOOP
    IF jsonb_typeof(v_phase) <> 'object' OR length(btrim(coalesce(v_phase->>'name', ''))) NOT BETWEEN 1 AND 120
      OR jsonb_typeof(coalesce(v_phase->'tasks', 'null')) <> 'array' THEN
      RAISE EXCEPTION 'each phase needs a name (up to 120 characters) and a task list' USING ERRCODE = '22023';
    END IF;
    IF coalesce(v_phase->>'dueAfter', 'onboarding') NOT IN ('onboarding', 'approval')
      OR (v_phase ? 'dueDays' AND jsonb_typeof(v_phase->'dueDays') <> 'null'
        AND (jsonb_typeof(v_phase->'dueDays') <> 'number' OR (v_phase->>'dueDays') !~ '^\d{1,3}$' OR (v_phase->>'dueDays')::int > 365)) THEN
      RAISE EXCEPTION 'a phase is due 0 to 365 days after onboarding or the client''s approval' USING ERRCODE = '22023';
    END IF;
    IF jsonb_array_length(v_phase->'tasks') > 100 THEN RAISE EXCEPTION 'up to 100 tasks in a phase' USING ERRCODE = '22023'; END IF;
    FOR v_task IN SELECT * FROM jsonb_array_elements(v_phase->'tasks') LOOP
      IF jsonb_typeof(v_task) <> 'object' OR length(btrim(coalesce(v_task->>'name', ''))) NOT BETWEEN 1 AND 300
        OR coalesce(v_task->>'owner', '') NOT IN ('team', 'client') THEN
        RAISE EXCEPTION 'each task needs a name (up to 300 characters) and is for the team or the client' USING ERRCODE = '22023';
      END IF;
      IF (v_task ? 'isApproval' AND jsonb_typeof(v_task->'isApproval') NOT IN ('boolean', 'null'))
        OR (v_task ? 'taskKey' AND jsonb_typeof(v_task->'taskKey') <> 'null' AND coalesce(v_task->>'taskKey', '') !~ '^[a-z0-9_]{1,60}$')
        OR v_task ? 'isOnboarding' THEN
        RAISE EXCEPTION 'bad task "%" (onboarding steps aren''t part of a funnel type''s template)', v_task->>'name' USING ERRCODE = '22023';
      END IF;
      v_i := v_i + 1;
      -- Timing (docs/ONBOARDING-REVAMP.md "Task timing and order"): starts startDays business days after work starts
      -- (0 to 365) and takes durationDays (1 to 365).
      IF (v_task ? 'startDays' AND jsonb_typeof(v_task->'startDays') <> 'null'
          AND (jsonb_typeof(v_task->'startDays') <> 'number' OR (v_task->>'startDays') !~ '^\d{1,3}$' OR (v_task->>'startDays')::int > 365))
        OR (v_task ? 'durationDays' AND jsonb_typeof(v_task->'durationDays') <> 'null'
          AND (jsonb_typeof(v_task->'durationDays') <> 'number' OR (v_task->>'durationDays') !~ '^\d{1,3}$' OR (v_task->>'durationDays')::int NOT BETWEEN 1 AND 365)) THEN
        RAISE EXCEPTION 'task "%" starts 0 to 365 days after work starts and takes 1 to 365 days', v_task->>'name' USING ERRCODE = '22023';
      END IF;
      IF v_task ? 'dependsOn' AND jsonb_typeof(v_task->'dependsOn') <> 'null' THEN
        v_dep := btrim(coalesce(v_task->>'dependsOn', ''));
        v_at := array_position(v_names, v_dep);
        IF jsonb_typeof(v_task->'dependsOn') <> 'string' OR v_at IS NULL OR v_at >= v_i
          OR (SELECT count(*) FROM unnest(v_names) n WHERE n = v_dep) <> 1 THEN
          RAISE EXCEPTION 'task "%" can only depend on an earlier task with a name no other task has', v_task->>'name' USING ERRCODE = '22023';
        END IF;
      END IF;
    END LOOP;
  END LOOP;
  NEW.updated_by := coalesce(auth.uid(), NEW.updated_by);
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.funnel_type_check() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app.funnel_type_ok(p_agency_id uuid, p_key text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE
    WHEN EXISTS (SELECT 1 FROM public.agency_funnel_types WHERE agency_id = p_agency_id)
      THEN EXISTS (SELECT 1 FROM public.agency_funnel_types WHERE agency_id = p_agency_id AND key = p_key AND archived_at IS NULL)
    ELSE p_key IN ('free_webinar', 'paid_webinar', 'vsl_call', 'paid_vsl_call', 'long_form_call', 'paid_long_form_call', 'cam', 'lead_magnet', 'lead_gen', 'blank')
  END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.funnel_type_ok(uuid, text) FROM public, anon, authenticated;
