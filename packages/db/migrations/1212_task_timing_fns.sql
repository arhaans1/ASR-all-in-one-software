-- Task timing and order (docs/ONBOARDING-REVAMP.md "Task timing and order"). A funnel type's template tasks gain
-- startDays and durationDays (business days after work starts) and dependsOn (the name of an earlier task); a launched
-- project's tasks keep them (project_tasks.start_days, duration_days, depends_on), and a task can't be ticked until the
-- one it depends on is done.

-- The template check: 0636's, plus the new task fields.
CREATE OR REPLACE FUNCTION app.funnel_type_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_phase jsonb; v_task jsonb; v_names text[]; v_i int := 0; v_dep text; v_at int;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.key NOT IN ('free_webinar', 'paid_webinar', 'vsl_call', 'paid_vsl_call', 'long_form_call', 'cam', 'lead_magnet', 'lead_gen', 'blank')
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

-- A project task's prerequisite: a task of the same project, never itself or one that (in turn) waits for it; and a
-- task can't be ticked done while its prerequisite isn't. SECURITY DEFINER so the check reads the project's tasks
-- whatever the person's own view of them (a client ticks through app.set_client_task).
CREATE FUNCTION app.project_task_order() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_next uuid; v_steps int := 0; v_name text; v_done boolean;
BEGIN
  IF NEW.depends_on IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.depends_on IS DISTINCT FROM OLD.depends_on) THEN
    IF NEW.depends_on = NEW.id OR NOT EXISTS (SELECT 1 FROM public.project_tasks t WHERE t.id = NEW.depends_on AND t.project_id = NEW.project_id) THEN
      RAISE EXCEPTION 'a task can only wait for another task of the same project' USING ERRCODE = '22023';
    END IF;
    v_next := NEW.depends_on;
    WHILE v_next IS NOT NULL AND v_steps < 1000 LOOP
      IF v_next = NEW.id THEN RAISE EXCEPTION 'those tasks would wait for each other' USING ERRCODE = '22023'; END IF;
      SELECT t.depends_on INTO v_next FROM public.project_tasks t WHERE t.id = v_next;
      v_steps := v_steps + 1;
    END LOOP;
  END IF;
  IF NEW.done AND NEW.depends_on IS NOT NULL AND (TG_OP = 'INSERT' OR NOT OLD.done) THEN
    SELECT t.name, t.done INTO v_name, v_done FROM public.project_tasks t WHERE t.id = NEW.depends_on;
    IF NOT coalesce(v_done, true) THEN
      RAISE EXCEPTION 'finish "%" first: this task waits for it', v_name USING ERRCODE = '22023';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.project_task_order() FROM public, anon, authenticated;
--> statement-breakpoint
CREATE TRIGGER project_task_order BEFORE INSERT OR UPDATE OF depends_on, done ON public.project_tasks FOR EACH ROW EXECUTE FUNCTION app.project_task_order();
