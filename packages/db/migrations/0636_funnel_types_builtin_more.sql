-- Funnel types per agency: Lead generation ("lead_gen") and Start from scratch ("blank") join the built-in list
-- (docs/ONBOARDING-REVAMP.md §9, docs/FUNNELS.md), so an agency that customised its list can add them with their
-- built-in keys. Same check as 0507 otherwise. Additive: no rows change.
CREATE OR REPLACE FUNCTION app.funnel_type_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_phase jsonb; v_task jsonb;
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
    END LOOP;
  END LOOP;
  NEW.updated_by := coalesce(auth.uid(), NEW.updated_by);
  RETURN NEW;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.funnel_type_check() FROM public, anon, authenticated;
