-- Funnel types and task templates per agency (docs/ONBOARDING-REVAMP.md §9). An agency without rows uses the built-in
-- list (packages/core/src/project-templates.ts); "Customise" in Client delivery copies it here, after which the
-- agency's own (non-archived) types are the ones its accounts can pick.

-- ── Checks ──────────────────────────────────────────────────────────────────────────────────────────────────────
-- Keys: the built-in ones (copied from the starter) or "agency_<slug>" (agreed with the funnel builder, whose own
-- types are never "agency_…"); a key never changes. The template: phases with tasks (the shared Client Onboarding
-- phase isn't part of it), due anchors from the built-in templates.
CREATE FUNCTION app.funnel_type_check() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE v_phase jsonb; v_task jsonb;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.key NOT IN ('free_webinar', 'paid_webinar', 'vsl_call', 'paid_vsl_call', 'long_form_call', 'cam', 'lead_magnet')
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
--> statement-breakpoint
CREATE TRIGGER funnel_type_check BEFORE INSERT OR UPDATE ON public.agency_funnel_types FOR EACH ROW EXECUTE FUNCTION app.funnel_type_check();
--> statement-breakpoint
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.agency_funnel_types FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.agency_funnel_types FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint

-- ── Access ──────────────────────────────────────────────────────────────────────────────────────────────────────
-- The agency's team reads them; people with Client delivery setup add and change them. Archived, never deleted
-- (accounts and projects hold the keys). Clients read only their account's type name (app.funnel_type_name).
ALTER TABLE public.agency_funnel_types ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
REVOKE ALL ON public.agency_funnel_types FROM anon, authenticated;
--> statement-breakpoint
GRANT SELECT, INSERT ON public.agency_funnel_types TO authenticated;
--> statement-breakpoint
GRANT UPDATE (name, project_name, builder_type, template, position, archived_at) ON public.agency_funnel_types TO authenticated;
--> statement-breakpoint
CREATE POLICY agency_funnel_types_select ON public.agency_funnel_types FOR SELECT TO authenticated USING (app.is_agency_member(agency_id));
--> statement-breakpoint
CREATE POLICY agency_funnel_types_insert ON public.agency_funnel_types FOR INSERT TO authenticated WITH CHECK (app.can_agency(agency_id, 'client_delivery.manage'));
--> statement-breakpoint
CREATE POLICY agency_funnel_types_update ON public.agency_funnel_types FOR UPDATE TO authenticated
  USING (app.can_agency(agency_id, 'client_delivery.manage')) WITH CHECK (app.can_agency(agency_id, 'client_delivery.manage'));
--> statement-breakpoint

-- ── Which types an account can pick ─────────────────────────────────────────────────────────────────────────────
-- The agency's own non-archived types once it has any, the built-in list before that.
CREATE FUNCTION app.funnel_type_ok(p_agency_id uuid, p_key text) RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE
    WHEN EXISTS (SELECT 1 FROM public.agency_funnel_types WHERE agency_id = p_agency_id)
      THEN EXISTS (SELECT 1 FROM public.agency_funnel_types WHERE agency_id = p_agency_id AND key = p_key AND archived_at IS NULL)
    ELSE p_key IN ('free_webinar', 'paid_webinar', 'vsl_call', 'paid_vsl_call', 'long_form_call', 'cam', 'lead_magnet')
  END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.funnel_type_ok(uuid, text) FROM public, anon, authenticated;
--> statement-breakpoint

-- 0501's function, now checking the type against the agency's list (keeping the account's current type is fine even
-- if it was archived since).
CREATE OR REPLACE FUNCTION app.set_funnel_type(p_sub_account_id uuid, p_type text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE s public.sub_accounts%ROWTYPE;
BEGIN
  IF NOT (app.has_module(p_sub_account_id, 'projects') AND app.can(p_sub_account_id, 'projects.edit')) THEN
    RAISE EXCEPTION 'not allowed to set the funnel type' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO s FROM public.sub_accounts WHERE id = p_sub_account_id AND deleted_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'client account not found' USING ERRCODE = 'P0002';
  END IF;
  IF p_type IS NOT NULL AND p_type IS DISTINCT FROM s.funnel_type AND NOT app.funnel_type_ok(s.agency_id, p_type) THEN
    RAISE EXCEPTION 'that isn''t one of the agency''s funnel types' USING ERRCODE = '22023';
  END IF;
  UPDATE public.sub_accounts SET funnel_type = p_type WHERE id = s.id;
END;
$$;
--> statement-breakpoint

-- The name of the account's funnel type for everyone who can open the account (the client can't read the agency's
-- list). NULL when the type is a built-in one the agency hasn't customised (the app has those names).
CREATE FUNCTION app.funnel_type_name(p_sub_account_id uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT t.name FROM public.sub_accounts s
  JOIN public.agency_funnel_types t ON t.agency_id = s.agency_id AND t.key = s.funnel_type
  WHERE s.id = p_sub_account_id AND s.deleted_at IS NULL
    AND (app.is_agency_member(s.agency_id) OR app.is_sub_account_member(s.id) OR app.platform_sub_access(s.id));
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.funnel_type_name(uuid) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.funnel_type_name(uuid) TO authenticated;
