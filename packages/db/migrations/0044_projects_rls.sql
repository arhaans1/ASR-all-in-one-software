-- Projects: the agency team works on them with the "projects" module; the client sees them and
-- ticks their own tasks with the "onboarding" module. Internal notes are team-only.
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.projects FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.projects FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.projects ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY projects_select ON public.projects FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'projects') OR app.has_module(sub_account_id, 'onboarding'));
--> statement-breakpoint
CREATE POLICY projects_write ON public.projects FOR ALL TO authenticated
  USING (app.has_module(sub_account_id, 'projects')) WITH CHECK (app.has_module(sub_account_id, 'projects'));
--> statement-breakpoint

CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.project_notes FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.project_notes FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.project_notes ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY project_notes_all ON public.project_notes FOR ALL TO authenticated
  USING (app.has_module(sub_account_id, 'projects')) WITH CHECK (app.has_module(sub_account_id, 'projects'));
--> statement-breakpoint

CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.project_phases FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.project_phases ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY project_phases_select ON public.project_phases FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'projects') OR app.has_module(sub_account_id, 'onboarding'));
--> statement-breakpoint
CREATE POLICY project_phases_write ON public.project_phases FOR ALL TO authenticated
  USING (app.has_module(sub_account_id, 'projects')) WITH CHECK (app.has_module(sub_account_id, 'projects'));
--> statement-breakpoint

CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.project_tasks FOR EACH ROW EXECUTE FUNCTION app.set_updated_at();
--> statement-breakpoint
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON public.project_tasks FOR EACH ROW EXECUTE FUNCTION app.audit_row();
--> statement-breakpoint
ALTER TABLE public.project_tasks ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY project_tasks_select ON public.project_tasks FOR SELECT TO authenticated
  USING (app.has_module(sub_account_id, 'projects') OR app.has_module(sub_account_id, 'onboarding'));
--> statement-breakpoint
CREATE POLICY project_tasks_write ON public.project_tasks FOR ALL TO authenticated
  USING (app.has_module(sub_account_id, 'projects')) WITH CHECK (app.has_module(sub_account_id, 'projects'));
--> statement-breakpoint

-- When a task is ticked, record when and by whom (an import may supply the original time).
CREATE FUNCTION app.project_task_completion() RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NOT NEW.done THEN
    NEW.completed_at := NULL;
    NEW.completed_by := NULL;
  ELSIF TG_OP = 'INSERT' THEN
    NEW.completed_at := coalesce(NEW.completed_at, now());
    NEW.completed_by := coalesce(NEW.completed_by, auth.uid());
  ELSIF NOT OLD.done THEN
    NEW.completed_at := now();
    NEW.completed_by := auth.uid();
  ELSE
    NEW.completed_at := OLD.completed_at;
    NEW.completed_by := OLD.completed_by;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER completion BEFORE INSERT OR UPDATE ON public.project_tasks FOR EACH ROW EXECUTE FUNCTION app.project_task_completion();
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.project_task_completion() FROM public, authenticated, anon;
--> statement-breakpoint

-- The client ticks (or unticks) one of their own tasks. Team tasks stay with the team.
CREATE FUNCTION app.set_client_task(p_task_id uuid, p_done boolean) RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_sub uuid; v_owner text;
BEGIN
  SELECT sub_account_id, owner INTO v_sub, v_owner FROM public.project_tasks WHERE id = p_task_id;
  IF NOT FOUND OR NOT (app.has_module(v_sub, 'onboarding') OR app.has_module(v_sub, 'projects')) THEN
    RAISE EXCEPTION 'task not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_owner <> 'client' THEN
    RAISE EXCEPTION 'only the team can tick this task' USING ERRCODE = '42501';
  END IF;
  UPDATE public.project_tasks SET done = p_done WHERE id = p_task_id;
  RETURN p_done;
END;
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app.set_client_task(uuid, boolean) FROM public, anon;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app.set_client_task(uuid, boolean) TO authenticated;
